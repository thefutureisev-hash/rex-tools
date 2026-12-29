# Outreach: sign in from the hub

`sso.php` lets the REX hub sign people in to Outreach (outreach.rexperts.co.uk), the PHP app that
lives on the hosting, not in this repo. To switch it on:

1. Upload `sso.php` next to Outreach's `index.php` (its web root). It replaces nothing.
2. Create `app/config/sso.php` on the server (not in git), holding the same `SSO_SECRET` as the hub:
   ```php
   <?php return 'the shared secret, at least 32 characters';
   ```
3. On the hub's Team page, give people Outreach access as **Admin**, or as a **Team member** with
   their Outreach username.

The hub only signs people in. Outreach's own passwords still work.
