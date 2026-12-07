// Sonde de disponibilité : une entreprise temporaire par shard lit et écrit chaque seconde
// à travers l'API. On arrête un primaire pendant qu'elle tourne et on observe.
//   docker compose exec app node /scripts/sonde.mjs [durée en secondes]
// Les entreprises créées sont supprimées à la fin.
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';

const { MongoClient, ObjectId } = createRequire('/app/package.json')('mongodb');

const DURATION_S = Number(process.argv[2] || 60);
const BASE = `http://127.0.0.1:${process.env.PORT || 8080}/api`;
const SHARDS = {
  shard1rs: 'mongodb://shard1-a:27018,shard1-b:27018,shard1-c:27018/?replicaSet=shard1rs',
  shard2rs: 'mongodb://shard2-a:27018,shard2-b:27018,shard2-c:27018/?replicaSet=shard2rs',
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function call(client, method, path, body) {
  const started = Date.now();
  try {
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(client.cookie && { Cookie: client.cookie }) },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    const cookie = response.headers.get('set-cookie');
    if (cookie) client.cookie = cookie.split(';')[0];
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null, ms: Date.now() - started };
  } catch (error) {
    return { status: error.name, body: null, ms: Date.now() - started };
  }
}

const remove = (client) => call(client, 'DELETE', '/company', { confirmName: client.name });

/** Crée des entreprises jusqu'à en avoir une sur chaque shard. */
async function prepare() {
  const connections = {};
  for (const [shard, uri] of Object.entries(SHARDS)) connections[shard] = await new MongoClient(uri).connect();
  const clients = {};
  try {
    for (let attempt = 0; attempt < 30 && Object.keys(clients).length < 2; attempt += 1) {
      const id = randomBytes(4).toString('hex');
      const client = { name: `Sonde ${id}` };
      const created = await call(client, 'POST', '/auth/register', {
        companyName: client.name,
        name: 'Sonde',
        email: `sonde-${id}@sonde.test`,
        password: randomBytes(12).toString('hex'),
      });
      if (created.status !== 201) throw new Error(`Inscription impossible : ${created.status}`);
      const companyId = new ObjectId(created.body.company._id);
      let shard;
      for (const [name, connection] of Object.entries(connections)) {
        const companies = connection.db(process.env.MONGO_DB || 'taskflow').collection('companies');
        if (await companies.findOne({ _id: companyId })) shard = name;
      }
      if (!shard || clients[shard]) {
        await remove(client);
        continue;
      }
      const project = await call(client, 'POST', '/projects', { name: 'Sonde', key: 'SND' });
      clients[shard] = { ...client, shard, projectId: project.body._id, acknowledged: [], reads: [], writes: [] };
    }
  } finally {
    for (const connection of Object.values(connections)) await connection.close();
  }
  return Object.values(clients).sort((a, b) => a.shard.localeCompare(b.shard));
}

let stop = false;
process.on('SIGINT', () => {
  stop = true;
});

const clients = await prepare();
console.log(`Sonde prête : ${clients.map((c) => `« ${c.name} » sur ${c.shard}`).join(', ')}`);
console.log(`Pendant ${DURATION_S} s, chaque entreprise lit ses projets et crée une tâche chaque seconde.\n`);
const origin = Date.now();
const elapsed = () => `${((Date.now() - origin) / 1000).toFixed(1).padStart(5)} s`;

// Lectures et écritures tournent indépendamment : une lecture qui attend ne masque pas les écritures.
async function every(client, kind, results, request) {
  while (!stop && Date.now() - origin < DURATION_S * 1000) {
    const start = elapsed();
    const result = await request(start);
    results.push(result);
    console.log(`${start}  ${client.shard}  ${kind} ${result.status} (${result.ms} ms)`);
    await sleep(1000);
  }
}

await Promise.all(
  clients.flatMap((client) => [
    every(client, 'lecture ', client.reads, () => call(client, 'GET', '/projects')),
    every(client, 'écriture', client.writes, async (start) => {
      const result = await call(client, 'POST', `/projects/${client.projectId}/tasks`, { title: `sonde ${start}` });
      if (result.status === 201) client.acknowledged.push(result.body._id);
      return result;
    }),
  ]),
);

console.log('\n=== Bilan ===');
for (const client of clients) {
  const { reads, writes } = client;
  const stored = await call(client, 'GET', `/projects/${client.projectId}/tasks`);
  const ids = new Set((stored.body ?? []).map((task) => task._id));
  const lost = stored.status === 200 ? client.acknowledged.filter((id) => !ids.has(id)).length : 'non vérifié';
  console.log(
    `${client.shard} : ${reads.filter((r) => r.status === 200).length}/${reads.length} lectures réussies ` +
      `(max ${Math.max(...reads.map((r) => r.ms))} ms), ` +
      `${client.acknowledged.length}/${writes.length} écritures réussies (max ${Math.max(...writes.map((r) => r.ms))} ms), ` +
      `écritures acquittées perdues : ${lost}`,
  );
  const removed = await remove(client);
  if (removed.status !== 204) console.log(`  « ${client.name} » n'a pas pu être supprimée (${removed.status})`);
}
