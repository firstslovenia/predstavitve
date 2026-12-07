-- Predstavitve po razredih — SQLite schema (version: PRAGMA user_version below; history in src/migrations.js)
-- Replaces the spreadsheet sheets with tables (editable data) and views (formula sheets).
-- server.js runs this on an empty database (then seed.sql), and uses it to migrate older databases:
-- old tables are renamed, these are created, and matching columns are copied over.

PRAGMA user_version = 12;

-- Which round this database belongs to (one row). Checked when a .db file is imported into a round.
CREATE TABLE round_info (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  uid TEXT NOT NULL,
  name TEXT NOT NULL
);

-- App settings (Nastavitve → Omejitve)
CREATE TABLE setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT INTO setting(key, value) VALUES
  ('max_periods', '14'),       -- koliko ur ima dan
  ('max_alternatives', '3'),   -- koliko alternativ poleg primarne opcije
  ('max_presenters', '4');     -- koliko predavateljev največ na predstavitev
-- Also here (not in the defaults): start_date / end_date (Nastavitve → Dnevi, "YYYY-MM-DD"), email_from, email_signature,
-- discord_webhook, discord_time, discord_last_sent.

-- Sheet "Profesorji": list of teachers (unique — the sheet highlighted duplicates).
CREATE TABLE teacher (
  name TEXT PRIMARY KEY NOT NULL CHECK (trim(name) <> ''),   -- NOT NULL: SQLite allows NULL in a TEXT PRIMARY KEY
  email TEXT CHECK (email IS NULL OR email LIKE '_%@_%')   -- To: of the e-mails (Emaili); optional
);
CREATE UNIQUE INDEX teacher_name_ci ON teacher (lower(trim(name)));

-- Header row of sheet "Urnik": the presentation days. label is generated from date (src/days.js): "SREDA" when the round's
-- period (setting start_date / end_date) is within one week, "SREDA 2. 12." when it spans more; sort_order follows date.
-- date is NULL only for a very old day whose label had no date.
CREATE TABLE day (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  date TEXT UNIQUE CHECK (date IS NULL OR date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]')
);

-- Dropdown values of column "Stanje".
CREATE TABLE stanje (
  label TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL DEFAULT 0,
  color TEXT CHECK (color IS NULL OR color GLOB '#[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]'),  -- cell colour on Termini
  confirmed INTEGER NOT NULL DEFAULT 0 CHECK (confirmed IN (0, 1)),  -- "potrjeno": the chosen option is shown bold
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1))             -- "opravljeno": set by the Opravljeno button on Minili termini
);

-- Start / end of each period (Nastavitve → Časi ur). Defaults are the school's bell times from v.sync.si; 0. ura has none.
CREATE TABLE period_time (
  period INTEGER PRIMARY KEY CHECK (period >= 0),
  start_time TEXT CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  end_time TEXT CHECK (end_time IS NULL OR end_time GLOB '[0-2][0-9]:[0-5][0-9]')
);
INSERT INTO period_time(period, start_time, end_time) VALUES
  (1, '07:30', '08:15'),
  (2, '08:20', '09:05'),
  (3, '09:10', '09:55'),
  (4, '10:00', '10:45'),
  (5, '11:05', '11:50'),
  (6, '11:55', '12:40'),
  (7, '12:45', '13:30'),
  (8, '13:35', '14:20'),
  (9, '14:25', '15:10'),
  (10, '15:30', '16:15'),
  (11, '16:20', '17:05'),
  (12, '17:10', '17:55'),
  (13, '18:00', '18:45'),
  (14, '18:50', '19:35');

-- One row per class (Oddelek) — sheets "Profesorji(editstanje)" + "Predstavitve(editdijaki)".
-- chosen_option: 0 = primarna opcija, 1..N = alternativa N, NULL = rabimo najdit alternativo
CREATE TABLE class (
  code TEXT PRIMARY KEY CHECK (trim(code) <> ''),
  sort_order INTEGER NOT NULL DEFAULT 0,
  stanje TEXT REFERENCES stanje(label) ON UPDATE CASCADE ON DELETE SET NULL,
  chosen_option INTEGER CHECK (chosen_option >= 0)
);

-- Candidate slots per class (option 0 = primarna, 1..max_alternatives = alternative).
CREATE TABLE slot_option (
  class_code TEXT NOT NULL REFERENCES class(code) ON UPDATE CASCADE ON DELETE CASCADE,
  option_no INTEGER NOT NULL CHECK (option_no >= 0),
  day_id INTEGER REFERENCES day(id) ON DELETE SET NULL,
  period INTEGER CHECK (period >= 0),
  room TEXT,
  subject TEXT,
  teacher TEXT REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE SET NULL,
  comment TEXT,   -- shown on Termini, in the daily Discord message and on Trenutno poteka; '!…' = Discord alert 10 min before
  PRIMARY KEY (class_code, option_no)
);

-- Students who can present (Dijaki page).
CREATE TABLE student (
  name TEXT PRIMARY KEY CHECK (trim(name) <> ''),
  student_class TEXT,                                                           -- Oddelek dijaka
  razrednik TEXT REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE SET NULL, -- razrednik
  imported_at TEXT    -- last timetable import from v.sync.si, ISO time (empty hours then count as free)
);

-- A student's own timetable: what they have in each day/period. subject '/' = prosta ura.
-- jaka / opravicilo are per hour (moved here from the presenter):
--   jaka: 1 = verjetno lahko, 0 = profesor ni obveščen / ne, NULL = prazno
--   opravicilo: 1 = zagotovo lahko (ima opravičilo)
CREATE TABLE student_lesson (
  student_name TEXT NOT NULL REFERENCES student(name) ON UPDATE CASCADE ON DELETE CASCADE,
  day_id INTEGER NOT NULL REFERENCES day(id) ON DELETE CASCADE,
  period INTEGER NOT NULL CHECK (period >= 0),
  subject TEXT,
  teacher TEXT REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE SET NULL,
  alternatives TEXT,        -- JSON: imported parallel group lessons [{subject, teacher, room}], the student picks one
  manual INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),  -- subject/teacher set by hand (or a group picked): kept on re-import
  jaka INTEGER CHECK (jaka IN (0, 1)),
  opravicilo INTEGER CHECK (opravicilo IN (0, 1)),
  willing INTEGER NOT NULL DEFAULT 0 CHECK (willing IN (0, 1)),  -- "pripravljen manjkati": added to every presentation at this hour
  PRIMARY KEY (student_name, day_id, period)
);

-- A student's default flags per subject: every hour of theirs with this subject gets Jaka = 1 (jaka) and / or
-- "manjkam" (willing) — applied when the default is set and to new hours on import / copy. Jaka defaults are admin-only.
CREATE TABLE student_default (
  student_name TEXT NOT NULL REFERENCES student(name) ON UPDATE CASCADE ON DELETE CASCADE,
  subject TEXT NOT NULL COLLATE NOCASE CHECK (trim(subject) <> ''),   -- as in the timetable ('/' = free hour)
  jaka INTEGER NOT NULL DEFAULT 0 CHECK (jaka IN (0, 1)),
  willing INTEGER NOT NULL DEFAULT 0 CHECK (willing IN (0, 1)),
  PRIMARY KEY (student_name, subject)
);

-- Presenters of a class (at most max_presenters per class).
CREATE TABLE presenter (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_code TEXT NOT NULL REFERENCES class(code) ON UPDATE CASCADE ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  student_name TEXT REFERENCES student(name) ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX presenter_class ON presenter(class_code);

-- Checklist page: teachers ticked off in a category (e.g. they were already sent an e-mail). Belongs to the round
-- (a new round starts with an empty checklist). category: 'predstavitve' = a presentation is held in their lesson,
-- 'razredniki' = razrednik of a presenter, 'ure' = a presenter has their lesson at the presentation's hour.
CREATE TABLE teacher_check (
  category TEXT NOT NULL CHECK (category IN ('predstavitve', 'razredniki', 'ure')),
  teacher TEXT NOT NULL REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE CASCADE,
  PRIMARY KEY (category, teacher)
);

-- Emaili page: the user's own e-mail templates (kind: 'predstavitev' = asking a teacher to present in their lesson,
-- 'razrednik' = asking a razrednik to excuse presenters, 'profesor' = asking the teacher a presenter has a lesson with
-- to excuse them). A kind without a row uses the default text (src/routes/emails.js). Copied to a new round.
CREATE TABLE email_template (
  kind TEXT PRIMARY KEY CHECK (kind IN ('predstavitev', 'razrednik', 'profesor')),
  subject TEXT NOT NULL,
  body TEXT NOT NULL
);

-- '!' comments already posted to Discord 10 minutes before their presentation (one row per alert, never sent twice).
-- key = class | date | period | comment, so a moved slot or a changed comment is a new alert. Belongs to the round.
CREATE TABLE discord_alert (
  key TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL
);

-- ==== VIEWS ====

-- Date and time columns (for searching in the SQL konzola): date = 'YYYY-MM-DD', start_time / end_time = 'HH:MM' (the
-- period's times in Nastavitve → Časi ur), starts_at / ends_at = 'YYYY-MM-DDTHH:MM' (local time; NULL when a part is missing).

-- Each class with its chosen slot (columns D–H of "Predstavitve(editdijaki)").
CREATE VIEW v_class_slot AS
SELECT c.code, c.sort_order, c.stanje, c.chosen_option,
       s.day_id, d.label AS day_label, d.sort_order AS day_sort,
       s.period, s.room, s.subject, s.teacher, s.comment,
       d.date, t.start_time, t.end_time,
       d.date || 'T' || t.start_time AS starts_at, d.date || 'T' || t.end_time AS ends_at
FROM class c
LEFT JOIN slot_option s ON s.class_code = c.code AND s.option_no = c.chosen_option
LEFT JOIN day d ON d.id = s.day_id
LEFT JOIN period_time t ON t.period = s.period;

-- Every option of every class (primarna = 0, alternative 1..N), chosen or not, with its date and times.
CREATE VIEW v_slot_option AS
SELECT s.class_code, s.option_no, s.option_no = c.chosen_option AS chosen, c.stanje,
       s.day_id, d.label AS day_label, s.period, s.room, s.subject, s.teacher, s.comment,
       d.date, t.start_time, t.end_time,
       d.date || 'T' || t.start_time AS starts_at, d.date || 'T' || t.end_time AS ends_at
FROM slot_option s
JOIN class c ON c.code = s.class_code
LEFT JOIN day d ON d.id = s.day_id
LEFT JOIN period_time t ON t.period = s.period;

-- Every hour of the students' timetables with its date and times.
CREATE VIEW v_student_lesson AS
SELECT l.student_name, st.student_class, l.day_id, d.label AS day_label, l.period, l.subject, l.teacher,
       l.jaka, l.opravicilo, l.willing, l.manual,
       d.date, t.start_time, t.end_time,
       d.date || 'T' || t.start_time AS starts_at, d.date || 'T' || t.end_time AS ends_at
FROM student_lesson l
JOIN student st ON st.name = l.student_name
JOIN day d ON d.id = l.day_id
LEFT JOIN period_time t ON t.period = l.period;

-- Each presenter with the class slot, their class/razrednik and their own timetable at that hour.
-- A free hour ('/') counts as Jaka = 1 and Opravičilo = 1.
CREATE VIEW v_presenter_base AS
SELECT b.id, b.class_code, b.position, b.name, b.student_class, b.razrednik,
       b.subject_at_hour, b.profesor,
       CASE WHEN b.name IS NULL THEN NULL
            WHEN b.subject_at_hour = '/' THEN 1 ELSE b.lesson_jaka END AS jaka,
       CASE WHEN b.name IS NULL THEN NULL
            WHEN b.subject_at_hour = '/' THEN 1 ELSE b.lesson_opravicilo END AS opravicilo,
       b.day_id, b.day_label, b.day_sort, b.period, b.room, b.class_teacher,
       b.date, b.start_time, b.end_time, b.starts_at, b.ends_at
FROM (
  SELECT p.id, p.class_code, p.position, p.student_name AS name,
         st.student_class, st.razrednik,
         COALESCE(l.subject, CASE WHEN st.imported_at IS NOT NULL THEN '/' END) AS subject_at_hour, -- '/' = prosto
         l.teacher AS profesor,          -- profesor, ki uči dijaka to uro
         l.jaka AS lesson_jaka, l.opravicilo AS lesson_opravicilo,
         v.day_id, v.day_label, v.day_sort, v.period, v.room, v.teacher AS class_teacher,
         v.date, v.start_time, v.end_time, v.starts_at, v.ends_at
  FROM presenter p
  JOIN v_class_slot v ON v.code = p.class_code
  LEFT JOIN student st ON st.name = p.student_name
  LEFT JOIN student_lesson l ON l.student_name = p.student_name AND l.day_id = v.day_id AND l.period = v.period
) b;

-- Columns AK–AN of "Predstavitve(editdijaki)": counts + status per class.
CREATE VIEW v_class AS
WITH counts AS (
  SELECT class_code,
         count(name)                             AS n_presenters,
         count(*) FILTER (WHERE opravicilo = 1)  AS zagotovo,
         count(*) FILTER (WHERE jaka = 1)        AS verjetno
  FROM v_presenter_base GROUP BY class_code
)
SELECT v.*,
       COALESCE(k.n_presenters, 0) AS n_presenters,
       COALESCE(k.zagotovo, 0)     AS zagotovo,
       COALESCE(k.verjetno, 0)     AS verjetno,
       CASE
         WHEN COALESCE(k.zagotovo,0) > 1 THEN 'Ni problemov'
         WHEN COALESCE(k.zagotovo,0) > 0 AND COALESCE(k.verjetno,0) > 1 THEN 'Samo en predavatelj, več mogoče'
         WHEN COALESCE(k.zagotovo,0) > 0 THEN 'Samo en predavatelj'
         WHEN COALESCE(k.verjetno,0) > 0 THEN 'Noben predavatelj ni zagotovo'
         ELSE 'Ni predavateljev'
       END AS status
FROM v_class_slot v
LEFT JOIN counts k ON k.class_code = v.code;

-- Sheet "DijakiPredstavitve(sistemska)": presenters with their class's count + status.
CREATE VIEW v_presenter AS
SELECT b.*, v.n_presenters, v.status
FROM v_presenter_base b
JOIN v_class v ON v.code = b.class_code;
