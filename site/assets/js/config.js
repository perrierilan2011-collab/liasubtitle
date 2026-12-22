/* Configuration du site vitrine Lia Subs.
 * Modifiez ce fichier pour brancher votre application Discord et publier une nouvelle version.
 *  - discordClientId : « Application ID » de votre application Discord (portail développeur).
 *    Laissez vide pour afficher le guide de configuration dans l'onglet Compte.
 *  - redirectUri : URL de redirection du site ET de l'application de bureau.
 *    Déclarez exactement cette URL dans Discord → OAuth2 → Redirects.
 *    La page /callback relaie le code OAuth de l'application vers 127.0.0.1:53682
 *    et renvoie le jeton du site vers son onglet Compte.
 *  - files : noms, tailles et empreintes SHA-256 des installeurs.
 *  - downloadBase : dossier ou URL de base des installeurs. En production, il pointe vers
 *    les assets de la release GitHub (les .exe dépassent la limite de 100 Mo par fichier de git).
 */
window.LIASUBS_SITE_CONFIG = {
  version: '1.0.0',
  releaseDate: '22 décembre 2026',
  siteUrl: 'https://liasubtitle.vercel.app/',
  discordClientId: '1585039329548443681',
  redirectUri: 'https://liasubtitle.vercel.app/callback',
  downloadBase: 'https://github.com/perrierilan2011-collab/liasubtitle/releases/download/v1.0.0/',
  files: {
    setup: {
      name: 'Lia-Subs-Setup-1.0.0.exe',
      sizeMB: 144.2,
      sha256: '4BCB7E2D9E71D2A0FD8F097E3900F8116164AD127ABBB904C35380A58032BEBF',
    },
    portable: {
      name: 'Lia-Subs-1.0.0-portable.exe',
      sizeMB: 118.6,
      sha256: '1B8B2158E66AE972312D1ED1D4FAA1408A8C68D5D18528B67B097C5F6B3DAD87',
    },
  },
};
