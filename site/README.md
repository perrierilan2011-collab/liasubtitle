# Site vitrine Lia Subs

Site statique autonome (HTML + CSS + JavaScript, sans build ni dépendance) qui présente Lia Subs : accueil, fonctionnalités, Montage IA, style Reels, téléchargement, compte Discord et FAQ.

## Structure

```
site/
├─ index.html                 # les 7 pages (SPA par ancre : #accueil, #fonctionnalites, #montage-ia, #reels, #telechargement, #compte, #faq)
├─ assets/
│  ├─ css/site.css            # design system (même DA que l'application : charbon, bleu glacier, orange ember, Montserrat)
│  ├─ js/config.js            # version, Client ID Discord, fichiers et empreintes SHA-256
│  ├─ js/site.js              # routeur, animations, vidéo, compte Discord (OAuth2 implicite)
│  ├─ fonts/                  # Montserrat (Medium → Black)
│  ├─ img/                    # logo, icônes, captures de l'application, poster de la vidéo
│  └─ video/
│     ├─ presentation.mp4     # vidéo de présentation 1920×1080 (1 min 14, voix off française)
│     └─ reels-demo.mp4       # démo 9:16 générée par le style Reels
└─ downloads/                 # copies locales des installeurs (non versionnées, voir la release GitHub)
```

## Mise en ligne (GitHub Pages)

Le site est publié automatiquement sur **https://perrierilan2011-collab.github.io/liasubtitle/** à chaque push sur `main` qui touche `site/` (workflow `.github/workflows/deploy-site.yml`). GitHub Pages sert directement le dossier `site/` ; aucune étape de build n'est nécessaire.

Les deux exécutables dépassent la limite GitHub de 100 Mo par fichier : ils ne sont donc pas versionnés dans git (`.gitignore`) mais attachés à la release **v1.0.0** du dépôt :

- https://github.com/perrierilan2011-collab/liasubtitle/releases/download/v1.0.0/Lia-Subs-Setup-1.0.0.exe
- https://github.com/perrierilan2011-collab/liasubtitle/releases/download/v1.0.0/Lia-Subs-1.0.0-portable.exe

Le site fonctionne aussi sur n'importe quel autre hébergement statique (Netlify, Vercel, nginx, OVH, etc.) : il suffit de publier le dossier `site/` tel quel. Sur **Vercel**, le fichier `vercel.json` à la racine du dépôt configure le projet pour servir directement `site/` sans installer ni builder l'application Electron (site en ligne : https://liasubtitle.vercel.app/). Pour un test local :

```powershell
# n'importe quel serveur statique, par exemple :
npx serve site
# ou PowerShell :
python -m http.server 8080 --directory site
```

## Configurer le compte Discord

1. Créez une application sur le [portail développeur Discord](https://discord.com/developers/applications).
2. Dans **OAuth2 → Redirects**, ajoutez l'URL exacte de la page d'accueil du site, sans ancre (`https://perrierilan2011-collab.github.io/liasubtitle/` ou `http://127.0.0.1:9580/index.html` en local).
3. Copiez l'**Application ID** dans `assets/js/config.js` :

```js
discordClientId: '123456789012345678',
// facultatif : redirectUri: 'https://votre-domaine.tld/',
```

Tant que `discordClientId` est vide, l'onglet **Compte** affiche un guide pas à pas (étapes illustrées, URL de redirection à copier, validation de l'identifiant). Le visiteur peut aussi saisir lui-même un Client ID dans la page : il est conservé uniquement dans son navigateur (`localStorage`).

Le site utilise le flux **OAuth2 implicite** (`response_type=token`, scope `identify`) : aucun secret n'est stocké, le jeton reste en `sessionStorage` et disparaît à la déconnexion ou à la fermeture de l'onglet. L'application de bureau, elle, utilise le flux **code + PKCE** avec un serveur local éphémère et un jeton chiffré (DPAPI).

## Publier une nouvelle version

1. Créez une release GitHub avec le tag `vX.Y.Z` (par exemple `v1.0.1`) et attachez-y l'installateur et le portable.
2. Dans `assets/js/config.js`, mettez à jour `version`, `releaseDate`, les noms de fichiers et `downloadBase` (URL de la nouvelle release, avec un `/` final).
3. Renseignez `sizeMB` et `sha256` (64 caractères hexadécimaux) pour chaque fichier :

```powershell
Get-FileHash .\site\downloads\Lia-Subs-Setup-1.0.0.exe -Algorithm SHA256
```

4. Poussez sur `main` : GitHub Pages redéploie le site automatiquement.

Le site affiche automatiquement la version, les tailles et les empreintes sur la page Téléchargement.

## Notes

- Toutes les pages sont accessibles par URL directe (`index.html#reels`, etc.) et les titres de page sont mis à jour pour le partage et le référencement.
- Les animations respectent `prefers-reduced-motion`.
- La vidéo de présentation est intégrée sur l'accueil et s'ouvre aussi dans une fenêtre modale depuis les autres pages.
- Aucune donnée n'est envoyée à un serveur Lia Subs : le site est entièrement statique.
