# perf-13 — A slider burst prepares and transfers every obsolete cloud field

**Kind:** worker latency and allocation · **Size:** medium · **Hardness:** mid

## Evidence

In bundled Chromium on a Ryzen 9 5950X, configure the [weather client](../src/weather/client.ts)
for Humid afternoon at 600×. After the initial reply, call
`update(0.3, settings)` to submit 180 simulated seconds. While that job
is outstanding, call `configure` for aerosol values 0.007 through 0.030
in increments of 0.001, reusing the same particle summaries.

The [worker](../src/weather/worker.ts) finished the step in 721 ms. The
last configuration arrived **414 ms later**. All 24 configurations
produced a response of 6,524,548 bytes each, including the diffusion and
absorption arrays. The client accepted only the last configuration. The
23 obsolete configurations transferred **150,064,604 bytes** in total,
excluding the step reply. This measures cumulative traffic during a
controlled burst. Peak memory and frame delay remain unmeasured.

The render client bounds outstanding state messages. The next worker
boundary checks revisions on receipt, after [coefficient preparation](../src/weather/transport.ts)
and transfer have already happened.

## Proposed fix

Coalesce pending optical edits while work is outstanding. Give the newest
configuration a reliable way to run once the worker is available, even
when the previous reply has become obsolete. Keep particle summaries tied
to what the worker actually received. Coordinate with [field readiness](fix-16-weather-settings-before-reset.md).

## How to verify

- Replay the burst and a real slider drag. Measure prepared snapshots,
  bytes transferred and time to the final usable field. Obsolete work
  should stay bounded as the number of edits grows.
- Compare the final arrays with serial preparation at the latest settings
  and the same simulation time. Exercise a particle-radius change, pause
  and restart during the burst. Check that the [worker tests](../tests/browser/weather-transport.spec.ts)
  still reject stale replies and a superseded request cannot stall the queue.

## Resolution (2026-12-13)

`WeatherClient` keeps at most one reply-producing request (step or optical
configuration) on the worker. A configuration made while one is outstanding
replaces the pending one; any reply, even an obsolete one, frees the worker
and sends the newest pending configuration, so a superseded request cannot
stall the queue. Particle summaries are attached by comparison with what was
actually sent, so a radius change inside a burst still reaches the worker.
A restart drops an unsent configuration.

Browser test (bundled Chromium, Ryzen 9 5950X, other tests running): Humid
afternoon at 600×, one 180 s step, then 24 aerosol edits 0.007–0.030 while it
runs. The worker sends 2 replies (13.0 MB) instead of 25 (about 163 MB, 150 MB
of them obsolete); the final usable field arrives 861 ms after the step was
requested, at 180 s, and its diffusion and absorption arrays equal serial
preparation at the latest settings exactly. Unit tests cover the burst with a
mid-burst radius change, no queued steps behind the outstanding one, radii not
resent, and a restart dropping an unsent edit.
