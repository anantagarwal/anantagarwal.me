---
author: Anant Agarwal
pubDatetime: 2026-12-24T01:03:48Z
title: "Back-of-the-Envelope Estimation: Sizing Systems Before You Build"
featured: false
draft: false
tags:
  - system-design
  - architecture
  - distributed-systems
  - software-engineering
description: "How Enrico Fermi's order-of-magnitude estimation helps engineers size front doors, caches, queues, and databases before writing code."
---

Before you pick a database, draw microservice boundaries, or provision a cluster, you should know within an order of magnitude how hard your system is going to be hit. Most architectural mistakes happen because someone either built a distributed rocket ship for 20 requests per second or put a single unindexed table in front of a traffic pattern that will saturate disk IOPS by Friday.

Back-of-the-envelope estimation is how you avoid both traps in ten minutes. The goal is not a precise forecast. It is to bound the problem tightly enough that the right tradeoffs become obvious.

## Fermi's trick: decompose and bound

Physicist Enrico Fermi was famous for estimating seemingly unknowable quantities with almost no data. At the Trinity nuclear test in 1945, he dropped small scraps of paper as the blast wave passed, measured how far they blew back, and estimated the bomb's yield at roughly 10 kilotons of TNT before the official instruments were even read (the actual yield was around 20 kilotons).

In classrooms and engineering interviews, his name is most closely tied to the classic "How many piano tuners are in Chicago?" puzzle. There is no historical record proving Fermi posed that exact question verbatim, though it became the canonical example of how he taught students at the University of Chicago to reason without a lookup table. You start from a rough anchor (Chicago has ~3 million people, or ~1 million households), guess the fraction with a piano (say 1 in 10, tuned once a year: 100,000 tunings/year), and divide by what one tuner can handle (~4 pianos/day across 250 workdays, or 1,000 tunings/year). You land around 100 piano tuners.

Fermi's method works because multiplying several rough estimates together tends to cancel out errors, as long as you do not systematically bias every guess in the same direction. If you overestimate one factor by 2x and underestimate another by 2x, you still land in the right ballpark.

In software, you rarely need three significant figures. You need to know whether a number is $10^2$, $10^4$, or $10^6$. A handful of anchor numbers gets you through most design reviews:

- **Seconds in a day:** $86,400 \approx 10^5$. One million events per day is roughly $10$ per second.
- **Peak-to-average ratio:** Steady traffic is rare. A 3x to 5x multiplier covers normal daily peaks; flash sales or webhook storms can hit 10x or more.
- **Latency orders of magnitude:** L1 cache is nanoseconds, RAM is ~100 nanoseconds, NVMe SSD reads are ~100 microseconds, and a same-region network hop is ~0.5 milliseconds.
- **Storage units:** 1 million records at 1 KB each is 1 GB. Multiply by 365 days and you immediately see whether you are dealing with gigabytes or terabytes per year.

## Sizing the front door: QPS, bandwidth, and spikes

Every estimate starts at the front door, because ingress traffic dictates everything downstream. Suppose you are designing a link-shortening or event-tracking service for 10 million daily active users (DAU), where each user triggers 5 reads and 1 write per day.

Average read volume is 50 million requests per day:

$$
\text{Average Read QPS} \approx \frac{5 \times 10^7}{10^5} = 500\text{ req/s}
$$

Writes sit around 10 million per day, or roughly $100\text{ req/s}$ on average. Applying a 5x peak factor gives you a working target of **2,500 read QPS** and **500 write QPS**. If each payload is 1 KB, combined peak ingress and egress bandwidth sits around $3\text{ MB/s}$ ($24\text{ Mbps}$).

Those numbers immediately clarify your front-door architecture:

- **Network and TLS:** $24\text{ Mbps}$ will not saturate a modern NIC, so bandwidth is not your bottleneck. Connection churn and TLS handshakes can still hurt if clients do not reuse connections.
- **Edge and CDN:** If reads are mostly public and immutable (like a redirect target), a CDN at the front door absorbs most of that 2,500 QPS before it ever touches your origin.
- **Rate limiting and shedding:** Knowing your global peak is 500 write QPS gives you a concrete budget for per-tenant rate limits so one misbehaving client cannot starve the rest.

Just as importantly, 2,500 QPS tells you what you do _not_ need. You do not need a complex multi-region active-active mesh on day one unless latency or compliance requires it.

## Caches, queues, and databases: where the numbers force tradeoffs

Once you have front-door QPS, read/write ratios, and payload sizes, the numbers push you toward specific architectural seams.

```mermaid
flowchart LR
    Client["Client Traffic<br/>2.5k read / 500 write QPS"] --> Edge["Front Door<br/>TLS, Rate Limit, CDN"]
    Edge --> App["App Servers"]
    App -->|"80/20 hot reads"| Cache[("Cache<br/>~1 GB working set")]
    App -.->|"Async bursty work"| Queue["Queue<br/>Absorbs spikes"]
    App -->|"Durable writes"| DB[("Primary DB<br/>~3.65 TB / year")]
    Queue -.->|"Controlled rate"| DB

    classDef control stroke-width:2px;
    classDef data stroke-width:2px;
    class Edge,App,Queue control;
    class Cache,DB data;
```

### Caches: working set over total dataset

Engineers often ask how big a cache needs to be by looking at total database size. What actually matters is the **working set**: the subset of keys serving the bulk of your reads.

If 5 million unique items are read in a day at 1 KB per item, an 80/20 access pattern means 80% of reads hit just 20% of those keys, giving you a hot working set of **1 GB**. That fits comfortably in a single Redis node, or even in local in-process memory if you can tolerate a few seconds of staleness.

Caching trades consistency and operational complexity (eviction policies, cache stampedes when a hot key expires) for lower database IOPS and single-digit millisecond reads. If your read-to-write ratio is 1:1 with uniform random access, a cache adds cost and failure modes for almost no hit rate. The numbers tell you before you write the wrapper.

### Queues: decoupling burst from throughput

Queues exist to solve a mismatch between how fast work arrives and how fast downstream dependencies can finish it.

Suppose 500 peak write QPS requires calling a downstream webhook, generating a PDF, or updating a search index that takes 200 ms per call. By Little's Law ($L = \lambda W$), sustaining 500 requests per second at 200 ms each requires $500 \times 0.2 = 100$ concurrent in-flight operations during peak. If that downstream service slows to 2 seconds during a partial outage, you suddenly need 1,000 open connections and threads just waiting on I/O, and your front door starts timing out.

Putting a queue in front of that work lets your API acknowledge the write in a few milliseconds while workers drain the backlog at a controlled rate. The tradeoff is explicit: you give up synchronous confirmation and take on idempotency, dead-letter handling, and eventual consistency.

### Databases: growth rate and access patterns

Using our 10 million writes per day at 1 KB per row:

$$
\text{Annual Storage} \approx 10^7 \times 1\text{ KB} \times 365 \approx 3.65\text{ TB/year}
$$

Factor in replication (say 3x with a primary and two replicas) and index overhead (~30% to 50%), and you are looking at roughly 15 TB of provisioned disk per year.

On modern hardware, 500 write QPS and 3.65 TB/year does not force you into sharding on day one. A single well-indexed relational database with read replicas can handle that workload comfortably, especially if a cache is absorbing hot reads. By contrast, if your estimate came back at 50,000 write QPS and 100 TB/year, you would know immediately that single-node B-tree indexes will thrash, vacuuming or compaction will compete with live traffic, and you need partitioning or an append-only store from the start.

## Where estimation breaks down

Back-of-the-envelope math is a compass, not a load test. It fails predictably in a few places:

- **Hot keys and skew:** Averages hide concentration. Your system might average 2,500 QPS, yet a single viral post or enterprise tenant can send 40% of that traffic to one partition or one cache key.
- **Tail latency amplification:** If one request fans out to 10 internal services and each has a 1% chance of taking 500 ms, the odds that the overall request hits that slow path jump to roughly $1 - 0.99^{10} \approx 9.6\%$.
- **Serialization and framework overhead:** Raw payload math says 3 MB/s is trivial, yet parsing bloated JSON, running reflection-heavy ORMs, or allocating short-lived objects on every request can burn 5x more CPU than the network transfer itself.

> **Takeaway**: When an estimate puts you within 2x of a component's limit, treat it as already over the limit. Margin is what absorbs skew, GC pauses, and traffic spikes.

## Make the math cheap enough to throw away

The best habit you can build with Fermi estimation is keeping it disposable. Spend ten minutes on a whiteboard or scratchpad, write down the assumptions you are least sure about (peak multiplier, payload size, working-set skew), and let those numbers eliminate the architectures that clearly do not fit. If the real traffic looks different three months later, you still have the exact assumptions written down to adjust from.
