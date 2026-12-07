// Ajoute les shards au cluster et sharde les collections avant l'arrivée des données.
// Idempotent : un shard déjà présent ou une collection déjà shardée sont laissés tels quels.
const SHARDS = {
  shard1rs: 'shard1rs/shard1-a:27018,shard1-b:27018,shard1-c:27018',
  shard2rs: 'shard2rs/shard2-a:27018,shard2-b:27018,shard2-c:27018',
};

// Clés de sharding (justification : spécification technique de l’infrastructure, section 5).
const TENANT_KEY = { companyId: 'hashed', _id: 1 };
const SHARD_KEYS = {
  companies: { _id: 'hashed' },
  accounts: { _id: 'hashed' }, // l'_id est l'e-mail
  users: TENANT_KEY,
  projects: TENANT_KEY,
  tasks: TENANT_KEY,
  comments: TENANT_KEY,
  activities: TENANT_KEY,
};

const database = process.env.MONGO_DB || 'taskflow';
const cluster = new Mongo('mongodb://mongos:27017/');
const admin = cluster.getDB('admin');

const present = new Set(admin.adminCommand({ listShards: 1 }).shards.map((shard) => shard._id));
for (const [name, connection] of Object.entries(SHARDS)) {
  if (present.has(name)) {
    print(`shard ${name} : déjà dans le cluster`);
  } else {
    admin.adminCommand({ addShard: connection, name });
    print(`shard ${name} : ajouté`);
  }
}

admin.adminCommand({ enableSharding: database });

const metadata = cluster.getDB('config').getCollection('collections');
for (const [collection, key] of Object.entries(SHARD_KEYS)) {
  const namespace = `${database}.${collection}`;
  // `unsplittable` marque une collection connue du cluster mais non shardée.
  if (metadata.findOne({ _id: namespace, unsplittable: { $ne: true } })) {
    print(`${namespace} : déjà shardée`);
  } else {
    // Sur une collection vide à préfixe haché, MongoDB répartit d'emblée les chunks sur les shards.
    admin.adminCommand({ shardCollection: namespace, key });
    print(`${namespace} : shardée sur ${JSON.stringify(key)}`);
  }
}
