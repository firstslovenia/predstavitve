// SQL konzola (page SQL): read-only SELECT on the current round's database, and the tables / views with their columns
import { route } from '../http.js';
import { currentDbFile } from '../rounds.js';
import { runSelect } from '../sqlconsole.js';
import { q } from '../store.js';

route('POST', '/api/sql', (_, body) => runSelect(currentDbFile(), body.sql));

route('GET', '/api/sql/schema', () => q(`
  SELECT s.name, s.type, json_group_array(json_object('name', c.name, 'type', c.type)) AS columns
  FROM sqlite_schema s JOIN pragma_table_info(s.name) c
  WHERE s.type IN ('table', 'view') AND s.name NOT LIKE 'sqlite_%'
  GROUP BY s.name, s.type ORDER BY s.type, s.name`).map(r => ({ ...r, columns: JSON.parse(r.columns) })));
