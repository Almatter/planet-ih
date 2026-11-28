# Planet IH

Planet IH is a browser multiplayer prototype for [Isekai Hell](https://github.com/Almatter/IsekaiHell). Up to eight players can meet in a medieval fantasy tea house. Open **Customize avatar** before hosting or joining. The three bodies have their own four-direction walk cycles. The medium body is the furniture reference, with small at half scale and large at 1.5×. Your avatar choices and display name are saved in your browser. Click or tap the floor to move. WASD and arrow keys also work.

Avatars use painted anime-style layers. Outfit dye, skin, eyes, hair, ears, horns, tails, wings, and lips have separate color controls. The preview shows your choices from the front, left, right, and back.

## Align avatar artwork

Open **Customize avatar → Open alignment editor** or visit `avatar-studio.html`. Choose a view, pose, and test outfit. Select a part in **Layers**, then drag it, nudge it with the arrow keys, or enter the offsets. A higher draw order places a part in front. Adjustments can apply across all versions of a part in that view, to matching artwork or outfit, or to a specific body size as well.

The editor saves a draft in your browser. **Export layout** downloads `avatar-layout.json`. Replace the file in the repository root, commit it, and push it to the publishing branch. The game and its customizer both load that layout. The editor can also import the file to continue work on a draft.

For hair that straddles the face, unhide **Rear hair** to position a copy behind the head. Use the clip fields to trim the front **Hair** layer to the fringe you want to keep.

**Flip horizontally** inverts a layer in the chosen view. For side views, **Side eyes** offers two open-eye looks or a near-eye-only look. The near eye and far eye can be aligned independently.

## Join a room

1. Open [Planet IH](https://almatter.github.io/planet-ih/), choose **Host room**, then **Copy room link**.
2. Share that link privately with your guests. Opening it joins the room automatically using the display name and avatar saved in that browser, or the defaults on a first visit. **Join room** also accepts a pasted link.
3. Guests can reload the same tab to resume their session. Rooms hold up to eight players and expire after 24 hours or when the host closes them.

Room chat allows up to 100 characters per message. New messages appear in speech bubbles beside players for a few seconds. The fixed-height history scrolls, keeps the latest 100 messages for later arrivals and reloads, and clears when the room closes. The host can **Mute** a guest for a specified duration or **Kick** them. A muted guest can keep playing and reading chat, and can see how long remains on their mute.

The host can use **Edit** or **Delete** beside a chat message. Edits are marked in the chat history, and both actions update any matching speech bubble. Players can change their display name or avatar while connected and send the changes using **Apply profile to room**.

The host chooses the shared room background and music. Each player controls **Play music** and **Chat sound** for their own browser. New messages you miss show an unread count, which you can tap to jump to chat.

## Run locally

From this folder, run `pnpm install` and `pnpm worker:dev`. Start a static HTTP server in a second terminal and open [the local game](http://127.0.0.1:8786/). With the Worker running, `pnpm test:multiplayer` checks joining, recovery, and moderation.

```sh
python -m http.server 8786 --bind 127.0.0.1
```

## Publish on GitHub Pages

Push the files to a public `Almatter/planet-ih` repository. In **Settings → Pages**, select **Deploy from a branch**, then select the default branch and `/(root)`. The planned project URL is `https://almatter.github.io/planet-ih/`. The app uses relative asset paths and has no build step. [GitHub Pages setup](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## WebSocket backend

Deploy the Worker on Cloudflare Workers Free with `pnpm worker:deploy`. Set the deployed `wss://` origin in `multiplayer-config.js` and publish the GitHub Pages site. The Worker accepts connections from `SITE_ORIGIN` in `wrangler.jsonc`. Keep Cloudflare credentials in the CLI keyring.

## Older invites

The manual WebRTC flow is available at `?multiplayer=0`. Existing WebRTC links still open that flow. Its invitations and replies can contain network addresses, so share them privately.
