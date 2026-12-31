import { connect } from "node:net";

const socket = connect({ path: process.argv[2] ?? "", allowHalfOpen: true });
socket.on("error", (error) => {
  console.error(`Could not reach the team's hub: ${error.message}`);
  process.exit(1);
});
socket.on("end", () => {
  process.stdin.destroy();
  socket.end();
});
process.stdin.pipe(socket);
socket.pipe(process.stdout);
