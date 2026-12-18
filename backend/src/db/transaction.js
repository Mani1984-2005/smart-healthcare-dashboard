/**
 * Transaction control helpers.
 *
 * Keeping BEGIN/COMMIT/ROLLBACK here means controllers and services never
 * issue SQL directly; all data access lives in `src/repositories/`.
 */
export const beginTransaction = (client) => client.query('BEGIN');
export const commitTransaction = (client) => client.query('COMMIT');
export const rollbackTransaction = (client) => client.query('ROLLBACK');
