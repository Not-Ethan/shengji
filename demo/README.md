# Demo

The clip runs the actual app against its local Worker with three scripted opponents and one browser-controlled seat. It covers dealing, declaring, burying, calling, trick play, and reload/rejoin. It is a short round excerpt.

Run the app, then create a room with bots:

```sh
npm run dev
# In a second terminal:
node tests/integration/seed-room.ts --players 4 --speed fast --no-next
```

Join the printed URL. The separate Rust search experiment is not included in this repository.
