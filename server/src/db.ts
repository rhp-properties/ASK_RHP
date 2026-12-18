import sql from 'mssql/msnodesqlv8.js'

// Windows (integrated) authentication: queries run as the account running this service.
// Server and database come from .env so dev/prod is a config change, not a code change.
const server = process.env.SQL_SERVER ?? 'ussrhpsql01.rhp.local'
const database = process.env.SQL_DATABASE ?? 'rhp_dev'

let pool: Promise<sql.ConnectionPool> | null = null

export function getPool(): Promise<sql.ConnectionPool> {
  pool ??= new sql.ConnectionPool({
    connectionString:
      `Driver={ODBC Driver 18 for SQL Server};Server=${server};Database=${database};` +
      'Trusted_Connection=Yes;Encrypt=Yes;TrustServerCertificate=Yes;',
    requestTimeout: 30000,
  } as unknown as sql.config)
    .connect()
    .catch((err) => {
      pool = null
      throw err
    })
  return pool
}

// Read-only helper: only SELECT statements are allowed through it.
export async function select<T>(query: string): Promise<T[]> {
  if (!/^\s*select\b/i.test(query)) throw new Error('Only SELECT queries are allowed')
  const result = await (await getPool()).request().query<T>(query)
  return result.recordset
}

export const dbTarget = `${server}/${database}`
