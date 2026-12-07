# Regestion : gestion de projet SaaS multi-entreprises (partie II)

Application web de gestion de projet inspirée de Trello : entreprises isolées les unes des autres, utilisateurs, projets, tâches et tableau Kanban. Node.js 22, Express, React et MongoDB 8.0 en **cluster répliqué et shardé**. Les fonctionnalités et le code de l'application sont ceux de la partie I.

## Prérequis

Docker (avec Docker Compose) uniquement, et environ 4 Go de mémoire alloués à Docker. Au premier lancement, une connexion Internet est nécessaire pour télécharger les images et les dépendances.

## Démarrage

À la racine du projet :

```powershell
docker compose up -d --build
```

Puis ouvrir <http://localhost:8080>. Le premier démarrage prend une à deux minutes (hors téléchargements). Aucune autre commande n'est nécessaire.

La commande démarre, dans cet ordre :

| Service | Rôle |
|---|---|
| `cfg1`, `cfg2`, `cfg3` | Serveurs de configuration (replica set `cfgrs`) |
| `shard1-a`, `-b`, `-c` | Shard 1 (replica set `shard1rs`) |
| `shard2-a`, `-b`, `-c` | Shard 2 (replica set `shard2rs`) |
| `rs-init` | Initialise les trois replica sets, puis **s'arrête** |
| `mongos` | Routeur : seul point d'entrée de l'application |
| `sharding-init` | Ajoute les shards et sharde les collections, puis **s'arrête** |
| `seed` | Crée les validateurs et les index, insère les données de démonstration, puis **s'arrête** |
| `app` | API REST et interface web |

L'état `Exited (0)` de `rs-init`, `sharding-init` et `seed` est normal. Relancer la commande ne crée pas de doublons.

Si la partie I tourne encore sous le même nom de projet, l'ancien conteneur `mongo` est signalé comme orphelin : ses données restent intactes dans leurs propres volumes.

## Comptes de démonstration

Le mot de passe de tous les comptes est la valeur de `SEED_DEMO_PASSWORD` dans le fichier `.env`.

| Entreprise | E-mail | Rôle |
|---|---|---|
| Acme | `alice@acme.test` | Propriétaire |
| Acme | `bob@acme.test` | Administrateur |
| Acme | `chloe@acme.test` | Membre de tous les projets |
| Acme | `david@acme.test` | Membre du seul projet « Site web » |
| Globex | `gina@globex.test` | Propriétaire |
| Globex | `hector@globex.test` | Membre |

Le seed crée 30 entreprises au total, pour que la répartition entre shards soit visible.

On peut aussi inscrire une nouvelle entreprise depuis l'écran de connexion.

## Utilisation

1. **Tableau de bord** : mes tâches ouvertes, tâches en retard, répartition par statut.
2. **Projets** : ouvrir un projet affiche son Kanban.
   - Glisser une carte change son statut ou son ordre. Au clavier : sélectionner la carte avec `Tab`, la saisir avec `Espace`, la déplacer avec les flèches, la déposer avec `Espace`. `Entrée` ouvre la fiche.
   - Un clic ouvre la fiche : description, assigné, priorité, échéance, étiquettes, checklist, commentaires et historique.
   - **Gérer le projet** (propriétaire et administrateurs) : membres, colonnes, archivage, suppression.
3. **Utilisateurs** : annuaire de l'entreprise ; création, modification et suppression par le propriétaire et les administrateurs.
4. **Paramètres** : profil et mot de passe ; entreprise ; transfert de propriété et suppression de l'entreprise (propriétaire).

Seul un membre d'un projet peut se voir assigner une de ses tâches. Les changements faits par d'autres utilisateurs apparaissent après un rafraîchissement.

### Vérifier l'isolation

Se connecter avec `alice@acme.test`, ouvrir un projet et copier son adresse. Se déconnecter, se connecter avec `gina@globex.test`, puis coller l'adresse : l'application répond « Projet introuvable ».

## Démonstrations du cluster

### Réplication : rôles et copies des données

```powershell
docker compose exec mongos mongosh --quiet /scripts/replication.js
```

Chaque replica set doit montrer 1 `PRIMARY` et 2 `SECONDARY`, avec les mêmes comptages sur les trois membres d'un shard.

### Sharding : répartition et ciblage des requêtes

```powershell
docker compose exec mongos mongosh --quiet /scripts/sharding.js
```

Pour l'état complet du cluster :

```powershell
docker compose exec mongos mongosh --quiet --eval "sh.status()"
```

### Panne d'un primaire (automatisée, Windows)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\test-panne.ps1
```

Le script lance la sonde, arrête brutalement le primaire de `shard1rs`, le redémarre 30 s plus tard et affiche le bilan. Autres cibles : ajouter `-Jeu shard2rs` ou `-Jeu cfgrs`.

### Panne d'un primaire (à la main, tout système)

Dans un premier terminal, lancer la sonde pour 90 secondes :

```powershell
docker compose exec app node /scripts/sonde.mjs 90
```

Dans un second terminal, repérer le `PRIMARY` avec le script de réplication, puis l'arrêter (ici `shard1-a`) :

```powershell
docker compose kill shard1-a
```

Après une trentaine de secondes, le redémarrer :

```powershell
docker compose start shard1-a
```

Résultat attendu : les requêtes du shard touché attendent environ 10 s puis réussissent ; l'autre shard n'est pas affecté. Un conteneur arrêté par `kill` ne redémarre pas seul : penser au `start`.

## Configuration

Tout se règle dans le fichier `.env`, sans modifier le code.

| Variable | Rôle |
|---|---|
| `MONGO_URI` | Chaîne de connexion MongoDB (vers `mongos`) |
| `MONGO_DB` | Nom de la base |
| `MONGO_WRITE_CONCERN` | Acquittement des écritures (`majority`) |
| `MONGO_CACHE_GB` | Cache mémoire de chaque nœud MongoDB (0.25 minimum) |
| `MONGO_OPLOG_MB` | Taille de l'oplog de chaque nœud |
| `PORT` | Port de l'application dans le conteneur |
| `APP_PORT` | Port publié sur la machine |
| `JWT_SECRET` | Clé de signature des sessions, 32 caractères minimum |
| `SEED_ENABLED` | `true` pour insérer les données de démonstration |
| `SEED_DEMO_PASSWORD` | Mot de passe des comptes de démonstration |

Le fichier `.env` fourni contient des valeurs de démonstration, pour que l'application démarre sans configuration. En production, remplacer ces valeurs, ne pas versionner ce fichier, activer l'authentification MongoDB et TLS, et servir l'application en HTTPS avec `COOKIE_SECURE=true`.

L'application n'est publiée que sur `127.0.0.1`. Aucun port MongoDB n'est publié sur la machine.

## Commandes utiles

État des services :

```powershell
docker compose ps -a
```

Journaux de l'initialisation :

```powershell
docker compose logs rs-init sharding-init seed
```

Console MongoDB (à travers le routeur) :

```powershell
docker compose exec mongos mongosh taskflow
```

Arrêt, en conservant les données :

```powershell
docker compose down
```

Arrêt et **suppression des données** de Regestion :

```powershell
docker compose down -v
```

`down -v` supprime les volumes du cluster ; ceux de la partie I ne sont pas touchés.

## Dépannage

| Symptôme | Solution |
|---|---|
| `port is already allocated` | Changer `APP_PORT` dans `.env`, puis relancer |
| Un nœud MongoDB redémarre en boucle ou le démarrage échoue | Vérifier la mémoire allouée à Docker, puis `docker compose logs <service>` |
| Connexion refusée avec les comptes de démonstration | Le mot de passe est fixé au premier seed. Après l'avoir changé dans `.env`, réinitialiser avec `docker compose down -v` |
| Réponse 503 | Un shard n'a plus de primaire. L'application reprend seule quand la majorité de ses membres revient |

## Tests

Les tests ne font pas partie des prérequis : ils demandent Node.js 20 ou plus sur la machine. La pile doit être démarrée.

Tests de bout en bout (isolation, droits, règles de gestion, requêtes simultanées) :

```powershell
node --test tests/api.test.mjs
```

Ils créent leurs propres entreprises et les suppriment à la fin. Après plusieurs exécutions rapprochées, la limite d'essais de connexion peut s'activer ; `docker compose restart app` la réinitialise.

Contrôle d'intégrité de la base, à copier puis exécuter dans le conteneur du routeur :

```powershell
docker compose cp tests/integrity.js mongos:/tmp/integrity.js
```

```powershell
docker compose exec mongos mongosh --quiet taskflow /tmp/integrity.js
```

## Organisation du code

```text
compose.yml, Dockerfile, .env
cluster/
  rs-init.js       initialisation des replica sets
  sharding-init.js ajout des shards et clés de sharding
scripts/
  replication.js   démonstration de la réplication
  sharding.js      démonstration de la répartition
  sonde.mjs        sonde de disponibilité
  test-panne.ps1   panne automatisée d'un primaire
server/src/
  config.js       variables d'environnement
  db.js           connexion et transactions
  scoped.js       dépôt lié à une entreprise (isolation)
  access.js       droits sur les projets et verrous des transactions
  schema.js       validateurs et index
  seed.js         données de démonstration
  routes/         API REST
  services/       règles métier partagées
client/src/       interface React
tests/            tests de bout en bout et contrôle d'intégrité
```
