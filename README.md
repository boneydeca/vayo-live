# Vayo Live (beta)

The spectator page for Vayo live run links: `https://boneydeca.github.io/vayo-live/live/#<link key>`.

Only the static page lives here. `live/config.js` holds the database's public address and its
**publishable** key, the same browser-safe values the Vayo app ships with. The database decides what
anyone can read: a link shows one run, only while the runner shares it.

No server keys, test data or route data are stored in this repository.
