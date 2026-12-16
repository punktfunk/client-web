import assert from "node:assert/strict";
import { test } from "node:test";
import { liveGame } from "./running.ts";

const other = { app_id: "steam:1", title: "Other", state: "running", plane: "native" };
const local = { app_id: "steam:2", title: "Desk", state: "running", plane: "local", endable: true };
const mine = { app_id: "steam:3", title: "Mine", state: "detached", plane: "web", endable: true };

test("this device's own streamed launch leads, and only it is resumed", () => {
  assert.deepEqual(liveGame([other, local, mine]), { title: "Mine", id: "steam:3", endable: true, resumable: true });
  assert.deepEqual(liveGame([other, local]), { title: "Desk", id: "steam:2", endable: true, resumable: false });
  assert.deepEqual(liveGame([other]), { title: "Other", id: "steam:1", endable: false, resumable: false });
  assert.equal(liveGame([{ ...mine, state: "exited" }]), undefined);
});
