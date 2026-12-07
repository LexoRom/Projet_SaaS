# Regestion : analyse des résultats

> Partie II · Observations des tests de réplication, de sharding et de panne
> Mesures du 07/12/2026 · Docker 29.4.3 sous Windows 11, 12 cœurs, 8 Go alloués à Docker · MongoDB 8.0

Les chiffres ci-dessous viennent d'une installation partie de volumes vides. Les identifiants d'entreprise étant tirés à chaque installation, **la répartition exacte et le shard de chaque entreprise changent d'une installation à l'autre**. Chaque mesure se reproduit avec les scripts du dossier `scripts/`.

## 1. Démarrage et fonctionnement de l'application

| Observation | Résultat |
|---|---|
| `docker compose up -d --build` seul, sans autre commande | Les 3 replica sets, les 2 shards, le sharding et les données de test sont en place ; l'application répond |
| Second `up` sur les mêmes volumes | Chaque étape détecte qu'elle est déjà faite ; aucun doublon, aucune erreur |
| Code de l'application | `server/`, `client/` et `Dockerfile` **identiques** à la partie I ; la connexion change uniquement par `.env` et `compose.yml` |
| Tests de bout en bout (`tests/api.test.mjs`) | **26 réussis sur 26**, dont l'isolation entre entreprises et les requêtes simultanées |
| Contrôle d'intégrité (`tests/integrity.js`) via `mongos` | `INTEGRITE OK`, 11 contrôles à 0 anomalie |
| Interface web | Connexion, tableau de bord, Kanban ; un glisser-déposer reste enregistré après rechargement |
| Mémoire des 11 conteneurs actifs | Environ 2 Go |

## 2. Réplication

Commande : `docker compose exec mongos mongosh --quiet /scripts/replication.js`

| Replica set | Membre | Rôle | Retard | Entreprises | Utilisateurs | Projets | Tâches |
|---|---|---|---|---|---|---|---|
| `shard1rs` | `shard1-a` | PRIMARY | 0 s | 16 | 85 | 39 | 464 |
| `shard1rs` | `shard1-b` | SECONDARY | 0 s | 16 | 85 | 39 | 464 |
| `shard1rs` | `shard1-c` | SECONDARY | 0 s | 16 | 85 | 39 | 464 |
| `shard2rs` | `shard2-a` | PRIMARY | 0 s | 14 | 71 | 29 | 277 |
| `shard2rs` | `shard2-b` | SECONDARY | 0 s | 14 | 71 | 29 | 277 |
| `shard2rs` | `shard2-c` | SECONDARY | 0 s | 14 | 71 | 29 | 277 |

`cfgrs` compte lui aussi 1 primaire et 2 secondaires, avec les mêmes métadonnées de chunks sur les trois membres.

**Analyse.** Chaque membre est lu directement, sans passer par le routeur : les trois membres d'un shard contiennent les mêmes volumes. Chaque document existe donc en **3 copies**. Avec `w: "majority"`, une écriture n'est acquittée qu'une fois présente sur au moins 2 d'entre elles.

## 3. Sharding

Commande : `docker compose exec mongos mongosh --quiet /scripts/sharding.js`

### 3.1 Répartition juste après le seed

| Collection | Clé | `shard1rs` | `shard2rs` |
|---|---|---|---|
| `companies` | `{ _id: "hashed" }` | 16 | 14 |
| `accounts` | `{ _id: "hashed" }` | 81 | 75 |
| `users` | `{ companyId: "hashed", _id: 1 }` | 85 | 71 |
| `projects` | `{ companyId: "hashed", _id: 1 }` | 39 | 29 |
| `tasks` | `{ companyId: "hashed", _id: 1 }` | 464 | 277 |
| `comments` | `{ companyId: "hashed", _id: 1 }` | 120 | 83 |
| `activities` | `{ companyId: "hashed", _id: 1 }` | 464 | 277 |

Chaque collection a un chunk sur chaque shard dès sa création.

**Analyse.** Les données sont bien présentes sur les deux shards. Les entreprises et les comptes se répartissent presque à égalité. Les tâches sont plus déséquilibrées (environ 63 % / 37 %) : le hachage répartit les **entreprises**, pas leur volume, et les 30 entreprises de test ont de 1 à 4 projets de 4 à 20 tâches. Le balancer ne corrige pas cet écart, car il n'agit qu'au-delà de plusieurs centaines de Mo de différence. Avec davantage d'entreprises, les écarts de taille se compensent mieux. Une seconde installation depuis zéro a d'ailleurs donné 337 tâches sur `shard1rs` et 404 sur `shard2rs` (45 % / 55 %).

### 3.2 Ciblage des requêtes

| Requête (`explain`) | Plan | Shards interrogés |
|---|---|---|
| Tâches d'Acme, filtrées par `companyId` | `SINGLE_SHARD` | 1 seul |
| Toutes les tâches « à faire », sans `companyId` | `SHARD_MERGE` | les 2 |

**Analyse.** C'est la justification principale de la clé. L'application filtre toujours par `companyId` : ses lectures métier vont à **un seul shard**, et ajouter des shards n'augmente pas le coût d'une requête. Le document `companies` d'une entreprise s'est trouvé sur le même shard que ses données pour les 30 entreprises.

### 3.3 Choix de la clé

`{ companyId: "hashed", _id: 1 }` réunit trois propriétés : requêtes ciblées (préfixe `companyId`), nouvelles entreprises dispersées (hachage, alors que des `ObjectId` croissants iraient tous sur le même shard), et grosse entreprise découpable (suffixe `_id`). La comparaison avec les clés écartées est dans la [spécification de l'infrastructure](specification-technique-infra.md#5-sharding).

Limite : une entreprise de petite taille reste entière sur un shard, qui porte toute sa charge.

## 4. Pannes

### 4.1 Méthode

`scripts/sonde.mjs` crée une entreprise temporaire sur chaque shard. Chacune lit ses projets et crée une tâche **chaque seconde, à travers l'API**. Pendant ce temps, le primaire est arrêté brutalement (`docker compose kill`), puis redémarré 30 s plus tard. À la fin, la sonde vérifie que chaque tâche acquittée existe encore.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-panne.ps1 -Jeu shard1rs
```

### 4.2 Perte du primaire d'un replica set

| Essai | Primaire arrêté | Nouveau primaire | Attente maximale, shard touché | Attente maximale, autre shard | Erreurs | Écritures acquittées perdues |
|---|---|---|---|---|---|---|
| 1 | `shard1-a` | `shard1-c` | 9,6 s | 49 ms | 0 | 0 |
| 2 | `shard2-c` | `shard2-a` | 10,7 s | 42 ms | 0 | 0 |
| 3 | `shard1-c` | `shard1-b` | 10,4 s | 40 ms | 0 | 0 |
| 4 | `cfg1` (configuration) | `cfg3` | aucune (47 ms) | aucune (47 ms) | 0 | 0 |

Chronologie relevée dans les journaux lors d'un essai préliminaire :

| Instant | Événement |
|---|---|
| 0 s | Arrêt brutal du primaire ; `mongos` constate la coupure en moins de 0,2 s |
| 9,6 s | Un secondaire n'a vu aucun primaire pendant 10 s (`electionTimeoutMillis`) : élection, gagnée en quelques millisecondes |
| 9,7 s | `mongos` connaît le nouveau primaire ; les requêtes en attente s'exécutent |

**Analyse.**

- **Reprise automatique, sans intervention manuelle** ni redémarrage de l'application.
- Pour les utilisateurs du shard touché, la panne se traduit par une **attente d'environ 10 s**, pas par une erreur.
- Les entreprises de l'autre shard ne voient rien : c'est un bénéfice du sharding sur la disponibilité.
- La perte du primaire des serveurs de configuration est invisible : `mongos` garde la carte des chunks en cache.
- **Cas isolé observé** lors d'un essai préliminaire : une lecture partie 0,1 s après l'arrêt a attendu **20 s**. Elle visait encore l'ancien primaire et a attendu l'expiration du délai de connexion de `mongos` (20 s), avant d'être rejouée avec succès. Elle n'a pas produit d'erreur.

### 4.3 Retour de l'ancien primaire

Au redémarrage, le nœud revient en **SECONDARY**, rattrape son retard avec l'oplog (0 s de retard et mêmes comptages quelques secondes après) et ne provoque pas de nouvelle élection : les priorités sont toutes égales.

### 4.4 Perte de la majorité (2 membres sur 3)

`shard1-a` et `shard1-b` arrêtés pendant 50 s :

| | `shard1rs` | `shard2rs` |
|---|---|---|
| Lectures réussies | 48 / 51 | 100 / 100 |
| Écritures réussies | 38 / 40 | 98 / 98 |
| Réponses en échec | **503** après 15 s (une écriture après 39 s) | aucune |
| Écritures acquittées perdues | 0 | 0 |

**Analyse.** Le membre restant ne peut pas être élu sans majorité : le shard devient indisponible plutôt que de risquer des données divergentes. L'application répond « base momentanément indisponible » (503) et non une erreur interne, puis **reprend seule** au retour des nœuds. Un replica set de 3 membres tolère la perte d'**un** membre, pas de deux.

## 5. Conclusion et limites

| Objectif du sujet | Résultat |
|---|---|
| Application fonctionnelle sur la nouvelle infrastructure | Atteint : 26 tests sur 26, code inchangé |
| Plusieurs copies des données | Atteint : 3 copies par shard, retard nul au repos |
| Répartition entre les shards | Atteint : les 7 collections sont présentes sur les 2 shards |
| Reprise après la perte d'un primaire | Atteint : environ 10 s, sans intervention |
| Initialisation et fixtures automatiques | Atteint : une seule commande |

Limites de cette maquette :

- **Un seul `mongos`** : son arrêt coupe l'accès à la base. En production, au moins deux, listés dans l'URI.
- **Une seule machine** : la réplication protège de la perte d'un conteneur, pas de celle de l'hôte.
- **Ni authentification ni TLS** entre les nœuds ; le réseau MongoDB est interne à Docker.
- La répartition suit le nombre d'entreprises, pas leur volume.
