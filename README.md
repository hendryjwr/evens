# Evens

Split costs with friends on your phone. No ads, no accounts, works offline.

- Split equally, by exact amounts, by percent or by shares
- Set how many people are in from the start; names are optional and friends claim their spot when they join
- See who has joined and who you're still waiting for
- Mix currencies in one group, with separate balances for each, or convert at a rate you type in
- Simplifies who pays who, so debts that cancel out disappear
- Share a group with a link; everyone sees changes within about 10 seconds
- Settle in US dollars with Venmo, opened with the person, amount and note filled in
- Edit or delete anything, record payments, download a CSV
- Installs to the home screen

GitHub Pages hosts the app. A free Supabase database passes changes between phones.
Without the database the app still works, but only on one phone.

## Set it up

### 1. Publish the app

Put this folder in a **public** GitHub repository, on a branch called `main`. (Pages on a private
repository needs a paid plan. The code is public, your expenses are not in it.)

In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**. Then open
**Actions → Test and publish → Run workflow**. Your address is `https://<username>.github.io/<repository>/`.

### 2. Turn on sharing

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste in all of [`supabase/schema.sql`](supabase/schema.sql) and run it.
3. Find the project URL and the **publishable** key in the project's API settings.
   Never use the secret or `service_role` key.
4. Put both in [`config.js`](config.js) and push. The site updates itself.

### 3. Tell your friends

Create a group, tap **Invite** and send the link. To install it, open the link, then:

- **iPhone:** in Safari, tap Safari's own Share button → Add to Home Screen. Do this from the group's
  page, so the icon opens that group. The first time, tap your name again.
- **Android:** browser menu → Add to Home screen.

## Changing the look

A group has a look, chosen when it's made or later in the Group tab, and everyone in it sees the same one. Each look is
a folder in [`themes/`](themes): a `theme.css` with the colours, a `cover.svg` picture, and optionally something to hang
along the top (Mexico has paper flags, Party has lights). `default` is also used for pages that don't belong to a group.

To add one: copy a folder, change the colours and the name in `data-look="…"`, and add it to `LOOKS` in `js/app.js`, the
stylesheets in `index.html` and the `FILES` list in `sw.js`. Keep the top third of the picture plain sky: titles go
above it. The app icon is separate, in `icons/`.

Titles use [Lilita One](https://fonts.google.com/specimen/Lilita+One) by Juan Montoreano, under the
[SIL Open Font License](https://openfontlicense.org).

## Good to know

- **The link is the key.** Anyone who has a group's link can see and change that group. There are no
  passwords, and a link can't be cancelled, so only send it to people in the group.
- **Keep the link somewhere,** such as your group chat. It is how you get back in on a new phone, or if the
  browser clears its storage.
- **Photos of bills** are shrunk on the phone, which also removes their location, and stored in your database. Anyone with
  the group's link can open them. Removing a photo deletes it from the database.
- **Updating from before photos?** Run `supabase/schema.sql` again. It's safe, and keeps your data.
- **You run the database,** so you can see every group's data in Supabase.
- **If two people edit the same expense at once,** the later edit wins.
- **Currencies stay separate** until someone taps **Convert a currency** in Balances and picks an exchange rate.
  Today's rate is filled in from [Frankfurter](https://frankfurter.dev) (it only receives the two currency codes), and you can type your own.
  You pick which entries it covers and whether new ones use the rate too. Original amounts are kept and it can be undone.
- **Evens records payments** but doesn't move money.
- **Quiet spells.** Supabase pauses unused free projects. `keep-awake.yml` prevents that, but GitHub turns
  scheduled workflows off after 60 days without a commit in a public repository. If sync stops, press Restore in
  Supabase and re-enable the workflow under Actions. Phones keep their data and catch up by themselves.

## Work on it

There is nothing to install and no build step. You need Node 20 or newer.

```bash
npm run dev
```

```bash
npm test
```

To try sync locally, create a Postgres database with `anon` and `authenticated` roles, load
`supabase/schema.sql`, and run `npm run dev -- --db <database>`.
