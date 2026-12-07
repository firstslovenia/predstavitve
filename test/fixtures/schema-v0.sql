-- Schema of an old round database at user_version 0 (structure only, taken from a real file of that version; no data).
CREATE TABLE teacher (
  name TEXT PRIMARY KEY CHECK (trim(name) <> '')
);

CREATE TABLE day (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE stanje (
  label TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE class (
  code TEXT PRIMARY KEY CHECK (trim(code) <> ''),
  sort_order INTEGER NOT NULL DEFAULT 0,
  stanje TEXT REFERENCES stanje(label) ON UPDATE CASCADE ON DELETE SET NULL,
  chosen_option INTEGER CHECK (chosen_option BETWEEN 0 AND 3),
  jaka_lahko INTEGER NOT NULL DEFAULT 0 CHECK (jaka_lahko IN (0, 1))   -- "Lahko Jaka pride?"
);

CREATE TABLE slot_option (
  class_code TEXT NOT NULL REFERENCES class(code) ON UPDATE CASCADE ON DELETE CASCADE,
  option_no INTEGER NOT NULL CHECK (option_no BETWEEN 0 AND 3),
  day_id INTEGER REFERENCES day(id) ON DELETE SET NULL,
  period INTEGER CHECK (period BETWEEN 0 AND 20),
  room TEXT,
  subject TEXT,
  teacher TEXT REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE SET NULL,
  PRIMARY KEY (class_code, option_no)
);

CREATE TABLE student (
  name TEXT PRIMARY KEY CHECK (trim(name) <> ''),
  student_class TEXT,                                                           -- Oddelek dijaka
  razrednik TEXT REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE SET NULL, -- razrednik
  imported_at TEXT   -- last timetable import from v.sync.si, ISO time (empty hours then count as free)
);

CREATE TABLE student_lesson (
  student_name TEXT NOT NULL REFERENCES student(name) ON UPDATE CASCADE ON DELETE CASCADE,
  day_id INTEGER NOT NULL REFERENCES day(id) ON DELETE CASCADE,
  period INTEGER NOT NULL CHECK (period BETWEEN 0 AND 20),
  subject TEXT,
  teacher TEXT REFERENCES teacher(name) ON UPDATE CASCADE ON DELETE SET NULL,
  alternatives TEXT,        -- JSON: imported parallel group lessons [{subject, teacher, room}], the student picks one
  PRIMARY KEY (student_name, day_id, period)
);

CREATE TABLE student_group (
  student_name TEXT NOT NULL REFERENCES student(name) ON UPDATE CASCADE ON DELETE CASCADE,
  subject TEXT NOT NULL,
  teacher TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (student_name, subject, teacher)
);

CREATE TABLE presenter (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_code TEXT NOT NULL REFERENCES class(code) ON UPDATE CASCADE ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  student_name TEXT REFERENCES student(name) ON UPDATE CASCADE ON DELETE CASCADE,
  jaka INTEGER CHECK (jaka IN (0, 1)),
  opravicilo INTEGER CHECK (opravicilo IN (0, 1))
);

CREATE UNIQUE INDEX teacher_name_ci ON teacher (lower(trim(name)));

CREATE INDEX presenter_class ON presenter(class_code);

CREATE VIEW v_class AS
WITH counts AS (
  SELECT class_code,
         count(student_name)                     AS n_presenters,
         count(*) FILTER (WHERE opravicilo = 1)  AS zagotovo,
         count(*) FILTER (WHERE jaka = 1)        AS verjetno
  FROM presenter GROUP BY class_code
)
SELECT c.code, c.sort_order, c.stanje, c.chosen_option, c.jaka_lahko,
       s.day_id, d.label AS day_label, d.sort_order AS day_sort,
       s.period, s.room, s.subject, s.teacher,
       COALESCE(k.n_presenters, 0) AS n_presenters,
       COALESCE(k.zagotovo, 0)     AS zagotovo,
       COALESCE(k.verjetno, 0)     AS verjetno,
       CASE
         WHEN COALESCE(k.zagotovo,0) > 1 THEN 'Ni problemov'
         WHEN COALESCE(k.zagotovo,0) > 0 AND COALESCE(k.verjetno,0) > 1 THEN 'Samo en predavatelj, več mogoče'
         WHEN COALESCE(k.zagotovo,0) > 0 AND c.jaka_lahko THEN 'Samo en predavatelj in Jaka'
         WHEN COALESCE(k.zagotovo,0) > 0 THEN 'Samo en predavatelj'
         WHEN COALESCE(k.verjetno,0) > 0 THEN 'Noben predavatelj ni zagotovo'
         WHEN c.jaka_lahko THEN 'Noben predavatelj ni 100% ampak lahko Jaka'
         ELSE 'Ni predavateljev, tudi Jaka ne more'
       END AS status
FROM class c
LEFT JOIN slot_option s ON s.class_code = c.code AND s.option_no = c.chosen_option
LEFT JOIN day d ON d.id = s.day_id
LEFT JOIN counts k ON k.class_code = c.code;

CREATE VIEW v_presenter AS
SELECT p.id, p.class_code, p.position, p.student_name AS name, p.jaka, p.opravicilo,
       st.student_class, st.razrednik,
       COALESCE(l.subject, CASE WHEN st.imported_at IS NOT NULL THEN '/' END) AS subject_at_hour, -- predmet to uro ('/' = prosto)
       l.teacher AS profesor,          -- profesor, ki uči dijaka to uro
       v.day_id, v.day_label, v.day_sort, v.period, v.room,
       v.teacher AS class_teacher, v.n_presenters, v.status
FROM presenter p
JOIN v_class v ON v.code = p.class_code
LEFT JOIN student st ON st.name = p.student_name
LEFT JOIN student_lesson l ON l.student_name = p.student_name AND l.day_id = v.day_id AND l.period = v.period;

PRAGMA user_version = 0;
