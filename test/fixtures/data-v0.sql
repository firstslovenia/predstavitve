-- Made-up rows for schema-v0.sql: Jaka / Opravičilo still on the presenter (v2), a picked group (v3), stanja without
-- colours (v4, v5), day labels with dates (v10), student_group / jaka_lahko that later versions drop.
INSERT INTO teacher(name) VALUES ('Prof A'), ('Prof B'), ('Razrednik C');
INSERT INTO day(id, label, sort_order) VALUES (1, 'SREDA 2. 12.', 0), (2, 'ČETRTEK 3. 12.', 1);
INSERT INTO stanje(label, sort_order) VALUES ('nismo pisal prof.', 0), ('dobil dovoljenje', 1), ('opravili predstavitev', 2);
INSERT INTO class(code, sort_order, stanje, chosen_option, jaka_lahko) VALUES
  ('G1A', 0, 'dobil dovoljenje', 0, 1), ('G2B', 1, NULL, 1, 0), ('G3C', 2, 'opravili predstavitev', NULL, 0);
INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher) VALUES
  ('G1A', 0, 1, 3, '101', 'MAT', 'Prof A'), ('G2B', 0, 1, 4, NULL, NULL, NULL), ('G2B', 1, 2, 2, '202', 'SLO', 'Prof B');
INSERT INTO student(name, student_class, razrednik, imported_at) VALUES
  ('Dijak Ena', 'R3A', 'Razrednik C', '2026-11-29T20:00'), ('Dijak Dva', 'R3B', NULL, NULL);
INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, alternatives) VALUES
  ('Dijak Ena', 1, 3, 'FIZ', 'Prof B', NULL),
  ('Dijak Ena', 2, 2, 'INF', 'Prof A', '[{"subject":"INF","teacher":"Prof A"},{"subject":"BIO","teacher":"Prof B"}]'),
  ('Dijak Dva', 2, 5, 'KEM', 'Prof B', '[{"subject":"KEM"},{"subject":"GEO"}]');
INSERT INTO student_group(student_name, subject, teacher) VALUES ('Dijak Ena', 'INF', 'Prof A');
INSERT INTO presenter(class_code, position, student_name, jaka, opravicilo) VALUES
  ('G1A', 0, 'Dijak Ena', 1, 0), ('G1A', 1, 'Dijak Dva', NULL, NULL), ('G2B', 0, 'Dijak Ena', 0, 1), ('G2B', 1, NULL, NULL, NULL);
