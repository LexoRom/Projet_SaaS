// Démonstration de la réplication : rôle de chaque membre, retard et copies des données.
//   docker compose exec mongos mongosh --quiet /scripts/replication.js
const database = process.env.MONGO_DB || 'taskflow';
const REPLICA_SETS = {
  cfgrs: ['cfg1:27019', 'cfg2:27019', 'cfg3:27019'],
  shard1rs: ['shard1-a:27018', 'shard1-b:27018', 'shard1-c:27018'],
  shard2rs: ['shard2-a:27018', 'shard2-b:27018', 'shard2-c:27018'],
};

// Connexion directe à un membre, secondaire compris, sans passer par mongos.
const connect = (host) =>
  new Mongo(`mongodb://${host}/?directConnection=true&readPreference=secondaryPreferred&serverSelectionTimeoutMS=3000`);

for (const [name, hosts] of Object.entries(REPLICA_SETS)) {
  print(`\n=== ${name} ===`);
  let status;
  for (const host of hosts) {
    try {
      status = connect(host).getDB('admin').adminCommand({ replSetGetStatus: 1 });
      break;
    } catch (error) {
      // Membre arrêté : on interroge le suivant.
    }
  }
  if (!status) {
    print('Aucun membre ne répond');
    continue;
  }
  const primary = status.members.find((member) => member.stateStr === 'PRIMARY');
  const rows = status.members.map((member) => {
    const row = { membre: member.name, role: member.stateStr };
    if (member.health !== 1) return row;
    if (primary) row.retard_s = Math.max(0, Math.round((primary.optimeDate - member.optimeDate) / 1000));
    const node = connect(member.name);
    if (name === 'cfgrs') {
      row.chunks = node.getDB('config').getCollection('chunks').countDocuments();
    } else {
      const data = node.getDB(database);
      for (const collection of ['companies', 'users', 'projects', 'tasks']) {
        row[collection] = data.getCollection(collection).countDocuments();
      }
    }
    return row;
  });
  console.table(rows);
}
print('\nDes comptages identiques entre les membres d’un shard montrent que chaque document existe en 3 copies.');
