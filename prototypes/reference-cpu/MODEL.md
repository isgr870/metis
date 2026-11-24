# Reference-CPU memory model

**Status:** Rules implemented by this prototype. Not a Metis Abstract Machine specification. Not normative for the project.

The MAM still has to decide what memory, movement, and synchronization mean independently of a machine. This note records the rules the interpreter actually enforces, so they can be tested, generalized, or thrown out.

## Vocabulary

A **lane** is one worker. It has private registers. A **tile** is a fixed gang of lanes that share a tile memory. A **launch** is every tile of one kernel. Tiles in a launch do not communicate. A **region** is a named device array: `in`, `out`, or `inout`. The host zeros `out` regions before the program. Kernels run in source order. That order is the only cross-tile schedule.

## Visibility

1. A lane’s registers are visible only to that lane, and only to later statements on that lane.
2. Tile memory is visible to the lane that wrote it. Other lanes in the tile see those writes only after a `barrier`, or after `reduce`, which includes a barrier.
3. Between barriers, tile cells are concurrent. Two writers, or a writer and a different reader, are a race. The interpreter reports it and does not publish the kernel. It does not pick a lane and continue.
4. A barrier or reduce is legal only when every lane in the tile reaches it. A barrier inside a divergent `if` is a model error.
5. Device loads see a snapshot taken at the start of the kernel. Stores are not visible to any tile, including the writer’s own later loads of that region, until the kernel publishes.
6. Publish is all-or-nothing. If two lanes or two tiles write the same device address, that is a conflict, not a last-writer-wins race. The kernel does not publish.
7. The next kernel, and then the host, sees device memory only after a successful publish. There is no mid-kernel flag, atomic, or grid barrier.
8. `reduce add` evaluates its operand on every lane, barriers, then adds those values in lane-id order with f32 rounding. The same sum is bound on every lane.

## Why the GEMM is shaped this way

Each tile owns a `T×T` piece of `C`. Lanes cooperatively stage panels of `A` and `B` into tile memory, barrier, then consume them. A second barrier stops the next panel’s stores from colliding with readers that have not finished. Edge tiles mask with ordinary `if`s, so a shape that is not a multiple of `T` is still defined. Nothing in that kernel depends on which tile runs first.
