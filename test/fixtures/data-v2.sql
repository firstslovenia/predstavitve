-- Made-up rows for schema-v2.sql: a student with "vse ure opravičene" (all_excused, v6) and own settings.
INSERT INTO setting(key, value) VALUES ('max_periods', '9'), ('max_alternatives', '2');
INSERT INTO teacher(name) VALUES ('Prof A'), ('Prof B');
INSERT INTO day(id, label, sort_order) VALUES (1, 'SREDA 2. 12.', 0);
INSERT INTO stanje(label, sort_order) VALUES ('pisal prof', 0);
INSERT INTO class(code, sort_order, stanje, chosen_option, jaka_lahko) VALUES ('G1A', 0, 'pisal prof', 0, 0), ('G2B', 1, NULL, 0, 0);
INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher) VALUES
  ('G1A', 0, 1, 3, '101', 'MAT', 'Prof A'), ('G2B', 0, 1, 5, '102', 'ANG', 'Prof B');
INSERT INTO student(name, student_class, razrednik, imported_at, all_excused) VALUES
  ('Dijak Ena', 'R3A', 'Prof B', '2026-11-29T20:00', 1), ('Dijak Dva', 'R3B', NULL, NULL, 0);
INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, jaka, opravicilo) VALUES
  ('Dijak Ena', 1, 3, 'FIZ', 'Prof B', 1, 0), ('Dijak Dva', 1, 5, 'ZGO', 'Prof A', 1, 0);
INSERT INTO presenter(class_code, position, student_name) VALUES ('G1A', 0, 'Dijak Ena'), ('G2B', 0, 'Dijak Ena'), ('G2B', 1, 'Dijak Dva');
