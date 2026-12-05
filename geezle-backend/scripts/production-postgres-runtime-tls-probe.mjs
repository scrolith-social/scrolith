import pg from 'pg';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

const expectedDatabase = process.env.SCROLITH_TLS_EXPECTED_DATABASE;
const connectionString = process.env.DATABASE_URL;

if (!expectedDatabase || !connectionString) {
  process.stderr.write('runtime_tls_probe=failed class=probe_configuration\n');
  process.exit(2);
}

const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5000 });
let prisma;
try {
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const rows = await prisma.$queryRaw`SELECT current_database() AS database_name`;
  if (rows.length !== 1 || rows[0].database_name !== expectedDatabase) {
    throw new Error('unexpected disposable database identity');
  }
  process.stdout.write('runtime_tls_probe=accepted\n');
} catch (error) {
  const messages = [];
  for (let current = error; current && messages.length < 5; current = current.cause) {
    messages.push(`${current.code ?? ''} ${current.message ?? ''}`);
  }
  const classification = /certificate|self.?signed|issuer|hostname|altname|ssl|tls|verify/i.test(messages.join(' '))
    ? 'tls_rejected'
    : 'connection_failed';
  process.stderr.write(`runtime_tls_probe=failed class=${classification}\n`);
  process.exitCode = 2;
} finally {
  try {
    if (prisma) await prisma.$disconnect();
    else await pool.end();
  } catch {
    process.exitCode ||= 2;
  }
}
