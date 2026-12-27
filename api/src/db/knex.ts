import knexLib, { Knex } from 'knex';
import { config } from '../config';

export const db: Knex = knexLib({
  client: 'mysql2',
  connection: {
    host: config.DB_HOST,
    port: config.DB_PORT,
    user: config.DB_USER,
    password: config.DB_PASSWORD,
    database: config.DB_NAME,
    charset: 'utf8mb4',
    // All timestamps are stored and exchanged in UTC.
    timezone: 'Z',
    dateStrings: false,
    decimalNumbers: true,
    multipleStatements: false,
  },
  pool: {
    min: 1,
    max: 10,
    afterCreate: (conn: any, done: (err: Error | null, conn: any) => void) => {
      conn.query("SET time_zone = '+00:00'", (err: Error | null) => done(err, conn));
    },
  },
});

export type Tx = Knex.Transaction | Knex;
