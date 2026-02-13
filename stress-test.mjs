
const DELAY_MS = parseInt(process.argv[2] || "0", 10);

const URI = "wss://m8jye5kjp0.execute-api.us-east-1.amazonaws.com/prod?groupId=chat";
const COUNT = 100;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ws = new WebSocket(URI);
let received = 0;

let lastCount = null;
let phase = "reset"; // reset -> push -> pop -> done

ws.addEventListener("open", () => {
  console.log(`Connected (delay: ${DELAY_MS}ms). Sending reset...`);
  ws.send(JSON.stringify({ action: "message", type: "reset" }));
});

ws.addEventListener("message", async (event) => {
  received++;
  const data = JSON.parse(event.data);
  lastCount = data.count;
  console.log(`[${received}] count=${data.count} items=[${data.items}]`);

  if (phase === "reset" && lastCount === 0) {
    phase = "push";
    console.log("\nReset acknowledged. Pushing values 1-100...");
    for (let i = 1; i <= COUNT; i++) {
      ws.send(JSON.stringify({ action: "message", type: "push", payload: i }));
      if (DELAY_MS > 0) await sleep(DELAY_MS);
    }
    console.log("All pushes sent.");
    return;
  }

  if (phase === "push" && lastCount === COUNT) {
    phase = "pop";
    console.log(`\nPush complete (${COUNT} items). Popping all values...`);
    for (let i = 0; i < COUNT; i++) {
      ws.send(JSON.stringify({ action: "message", type: "pop" }));
      if (DELAY_MS > 0) await sleep(DELAY_MS);
    }
    console.log("All pops sent.");
    return;
  }

  if (phase === "pop" && lastCount === 0) {
    phase = "done";
    console.log("\nPass! All values popped in order.");
    ws.close();
  }
});

ws.addEventListener("error", (event) => {
  console.error("WebSocket error:", event);
});

ws.addEventListener("close", () => {
  console.log(`Connection closed. Total messages received: ${received}`);
  process.exit(phase === "done" ? 0 : 1);
});

// Timeout after 60s
setTimeout(() => {
  console.log(`\nTimeout. Phase: ${phase}, final count: ${lastCount}`);
  ws.close();
}, 60000);
