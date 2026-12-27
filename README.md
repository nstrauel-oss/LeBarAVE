# Le Bar à VE

Le Bar à VE est une application mobile statique de réservation de créneaux de recharge. Elle est servie depuis `index.html` et utilise `AppChargeursVEConfig.json` pour sa configuration publique, puis Firebase Realtime Database pour lire et écrire les réservations.

## Utiliser l'application

Ouvrir `https://nstrauel-oss.github.io/LeBarAVE/` permet d'accéder à l'application publiée.

Un utilisateur sélectionne son pseudo et saisit son mot de passe. La session ne conserve dans `localStorage` que le pseudo (`lebarave_session_user`, voir `index.html`) ; le mot de passe n'est pas enregistré.

Les réservations sont uniques pour une combinaison `(date, slotId, chargerId)`. La clé Firebase est construite sous la forme `YYYYMMDD_<slotId>_<chargerId>`. Les entrées dont la date est plus ancienne que 365 jours sont supprimées lors de la synchronisation.

## Développement local

L'application n'a aucune dépendance à l'exécution ni étape de compilation. Pour l'ouvrir localement, servir les fichiers depuis la racine du dépôt :

```bash
python3 -m http.server 8000
```

Puis ouvrir `http://localhost:8000/`.

## Tests

Installer les dépendances de test, installer Chromium pour Playwright, puis lancer les tests end-to-end :

```bash
npm ci
npm run check:docs
npx playwright install chromium
npm test
```

`npm run check:docs` vérifie les commentaires JSDoc des fonctions, y compris les fonctions de test et les scripts intégrés à `index.html`. Cette vérification est aussi exécutée obligatoirement par la CI sur chaque push et pull request.

Les tests utilisent une configuration et un serveur Firebase simulés ; aucune réservation réelle n'est créée ni modifiée. Ils couvrent la validation de configuration, les sessions et réservations, les erreurs réseau, les dates et les parcours de navigation du calendrier.

`index.html` charge la configuration publique depuis un chemin relatif à la page :

```text
AppChargeursVEConfig.json
```

Cette URL est définie par `CONFIG_URL` dans `index.html`. Comme elle ne contient pas de nom d'hôte ni de chemin absolu, la configuration est chargée depuis le même répertoire que la page, quel que soit le domaine ou le sous-chemin utilisé pour le déploiement. La configuration locale `AppChargeursVEConfig.json` est donc également utilisée pendant un test local avec le serveur ci-dessus.

Les réservations utilisent le nœud partagé défini par `FIREBASE_NODE` dans `index.html` :

```text
AppChargeursVE/reservations
```

L'URL finale est construite à partir de `firebaseDbUrl` et se termine par ce nœud.

## Configuration

Modifier `AppChargeursVEConfig.json` avec les contraintes suivantes, appliquées par `validateConfig()` dans `index.html` :

| Champ | Contraintes |
| --- | --- |
| `firebaseDbUrl` | Obligatoire, sans slash final requis |
| `theme` | `ocean`, `forest`, `sunset`, `berry` ou `slate`; `ocean` est le repli |
| `users` | Tableau de 2 à 6 entrées |
| `chargers` | Exactement 2 entrées ; chaque `powerKw` doit être strictement positif |
| `slots` | Tableau de 1 à 2 entrées |
| `vehicles` | Tableau de 1 à 6 entrées ; chaque `name` est requis et `batteryKwh` doit être strictement positif |

Structure minimale des données :

```json
{
  "firebaseDbUrl": "https://<base-de-donnees>.firebasedatabase.app",
  "theme": "berry",
  "vehicles": [
    { "name": "Nom du véhicule", "batteryKwh": 85 }
  ],
  "users": [
    { "pseudo": "Alice", "password": "..." },
    { "pseudo": "Bob", "password": "..." }
  ],
  "chargers": [
    {
      "id": "Borne",
      "name": "Borne principale",
      "powerKw": 7.4,
      "description": "Wallbox"
    },
    {
      "id": "ChargeurMobile",
      "name": "Chargeur mobile",
      "powerKw": 3.7,
      "description": "Prise 16A"
    }
  ],
  "slots": [
    {
      "id": "HC1",
      "label": "Nuit",
      "start": "22:04",
      "end": "06:04"
    }
  ]
}
```

Les identifiants sont valides côté interface uniquement : ils sont publiés dans la configuration publique et ne doivent pas être considérés comme des secrets. Les règles de sécurité Firebase Realtime Database doivent protéger séparément les opérations en lecture et en écriture si l'accès doit être restreint.

## Déploiement

Le dépôt est composé de fichiers statiques. Publier `index.html`, `AppChargeursVEConfig.json` et `favicon.svg` à la racine du site d'hébergement suffit. Si Firebase est utilisé depuis un autre domaine que celui du site, les règles d'accès Firebase doivent autoriser les opérations GET, PUT et DELETE effectuées par `index.html`.
