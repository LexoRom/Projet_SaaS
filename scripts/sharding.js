// Démonstration du sharding : shards, clés, répartition réelle et ciblage des requêtes.
//   docker compose exec mongos mongosh --quiet /scripts/sharding.js
const database = process.env.MONGO_DB || 'taskflow';
const data = db.getSiblingDB(database);
const config = db.getSiblingDB('config');
const COLLECTIONS = ['companies', 'accounts', 'users', 'projects', 'tasks', 'comments', 'activities'];

print('=== Shards du cluster ===');
const shards = db.adminCommand({ listShards: 1 }).shards;
shards.forEach((shard) => print(`${shard._id} : ${shard.host}`));

print('\n=== Clés de sharding, chunks et documents par shard ===');
console.table(
  COLLECTIONS.map((name) => {
    const metadata = config.getCollection('collections').findOne({ _id: `${database}.${name}` });
    const row = { collection: name, cle: JSON.stringify(metadata.key) };
    const counts = data.getCollection(name).aggregate([{ $collStats: { count: {} } }]).toArray();
    for (const { _id: shard } of shards) {
      const chunks = config.getCollection('chunks').countDocuments({ uuid: metadata.uuid, shard });
      const documents = counts.find((c) => c.shard === shard)?.count ?? 0;
      row[shard] = `${documents} doc. / ${chunks} chunk(s)`;
    }
    return row;
  }),
);

print('=== Détail pour la collection tasks ===');
print(data.tasks.getShardDistribution());

print('\n=== Ciblage des requêtes (explain) ===');
const company = data.companies.findOne({ name: 'Acme' }) ?? data.companies.findOne();
const explain = (label, cursor) => {
  const plan = cursor.explain().queryPlanner.winningPlan;
  print(`${label}\n  -> ${plan.stage} : ${plan.shards.map((s) => s.shardName).join(', ')}`);
};
explain(`Avec companyId (tâches de « ${company.name} », comme le fait l'application)`, data.tasks.find({ companyId: company._id }));
explain('Sans companyId (toutes les tâches « à faire », jamais fait par l’application)', data.tasks.find({ status: 'todo' }));
