// Initialise les trois replica sets au premier démarrage, puis attend qu'ils soient prêts.
// Idempotent : un replica set déjà initialisé n'est pas modifié.
const REPLICA_SETS = [
  { name: 'cfgrs', configsvr: true, hosts: ['cfg1:27019', 'cfg2:27019', 'cfg3:27019'] },
  { name: 'shard1rs', hosts: ['shard1-a:27018', 'shard1-b:27018', 'shard1-c:27018'] },
  { name: 'shard2rs', hosts: ['shard2-a:27018', 'shard2-b:27018', 'shard2-c:27018'] },
];

const NOT_YET_INITIALIZED = 94;
const ALREADY_INITIALIZED = 23;
const TIMEOUT_MS = 180000;

const admin = (host) =>
  new Mongo(`mongodb://${host}/?directConnection=true&serverSelectionTimeoutMS=5000`).getDB('admin');

function initiate({ name, hosts, configsvr }) {
  const node = admin(hosts[0]);
  try {
    node.adminCommand({ replSetGetStatus: 1 });
    print(`${name} : déjà initialisé`);
    return;
  } catch (error) {
    if (error.code !== NOT_YET_INITIALIZED) throw error;
  }
  const config = { _id: name, members: hosts.map((host, id) => ({ _id: id, host })) };
  if (configsvr) config.configsvr = true;
  try {
    node.adminCommand({ replSetInitiate: config });
    print(`${name} : initialisé avec ${hosts.join(', ')}`);
  } catch (error) {
    if (error.code !== ALREADY_INITIALIZED) throw error;
  }
}

/** Prêt : un primaire et tous les autres membres secondaires. */
function waitUntilReady({ name, hosts }) {
  const deadline = Date.now() + TIMEOUT_MS;
  let last = 'aucune réponse';
  while (Date.now() < deadline) {
    try {
      const states = admin(hosts[0]).adminCommand({ replSetGetStatus: 1 }).members.map((m) => m.stateStr);
      last = states.join(', ');
      const primaries = states.filter((state) => state === 'PRIMARY').length;
      const secondaries = states.filter((state) => state === 'SECONDARY').length;
      if (primaries === 1 && primaries + secondaries === hosts.length) {
        print(`${name} : prêt (${last})`);
        return;
      }
    } catch (error) {
      last = error.message;
    }
    sleep(1000);
  }
  throw new Error(`${name} n'est pas prêt après ${TIMEOUT_MS / 1000} s : ${last}`);
}

REPLICA_SETS.forEach(initiate);
REPLICA_SETS.forEach(waitUntilReady);
