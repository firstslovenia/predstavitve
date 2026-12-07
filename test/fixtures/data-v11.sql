-- Made-up rows for schema-v11.sql: a teacher with name NULL (the import bug v12 cleans up) next to normal data.
INSERT INTO round_info(id, uid, name) VALUES (1, 'test-uid', 'Testna runda');
INSERT INTO setting(key, value) VALUES ('start_date', '2026-12-02'), ('end_date', '2026-12-03');
INSERT INTO teacher(name, email) VALUES ('Prof A', 'a@example.com'), (NULL, NULL), ('Prof B', NULL);
INSERT INTO day(id, label, sort_order, date) VALUES (1, 'SREDA', 0, '2026-12-02'), (2, 'ČETRTEK', 1, '2026-12-03');
INSERT INTO stanje(label, sort_order, color, confirmed, done) VALUES ('dobil dovoljenje', 0, '#b7e1cd', 1, 0);
INSERT INTO class(code, sort_order, stanje, chosen_option) VALUES ('G1A', 0, 'dobil dovoljenje', 0);
INSERT INTO slot_option(class_code, option_no, day_id, period, room, subject, teacher, comment) VALUES
  ('G1A', 0, 1, 3, '101', 'MAT', 'Prof A', '!prinesi projektor');
INSERT INTO student(name, student_class, razrednik, imported_at) VALUES ('Dijak Ena', 'R3A', 'Prof B', '2026-11-29T20:00');
INSERT INTO student_lesson(student_name, day_id, period, subject, teacher, jaka, willing) VALUES
  ('Dijak Ena', 1, 3, 'FIZ', 'Prof B', 1, 1), ('Dijak Ena', 1, 4, 'ŠVZ', NULL, NULL, 0);
INSERT INTO student_default(student_name, subject, jaka, willing) VALUES ('Dijak Ena', 'FIZ', 1, 1);
INSERT INTO presenter(class_code, position, student_name) VALUES ('G1A', 0, 'Dijak Ena');
INSERT INTO teacher_check(category, teacher) VALUES ('predstavitve', 'Prof A');
INSERT INTO email_template(kind, subject, body) VALUES ('predstavitev', 'Zadeva', 'Pozdravljeni {profesor}');
INSERT INTO discord_alert(key, sent_at) VALUES ('G1A|2026-12-02|3|!prinesi projektor', '2026-12-02T08:50');
