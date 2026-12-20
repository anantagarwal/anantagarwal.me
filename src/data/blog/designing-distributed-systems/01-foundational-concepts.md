---
author: Anant Agarwal
pubDatetime: 2026-12-20T02:16:00Z
title: "01. Foundational Concepts (Designing Distributed Systems, Part I)"
featured: false
draft: false
tags:
  - distributed-systems
  - kubernetes
  - reliability
  - idempotency
description: "Part I of Designing Distributed Systems (Chapters 1–2): why patterns matter, latency percentiles, compounding reliability, health checks, idempotency, delivery semantics, and Kubernetes."
---

**Series:** [Series Index](/posts/designing-distributed-systems/series-index) | **Next:** [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns)

## TL;DR

Distributed systems fail in ways single-process programs never do: networks drop responses after a ledger already committed a transfer, latency has heavy tails that averages hide, and small per-node failure rates multiply across fan-out calls. Naming repeatable patterns gives teams a shared architectural shorthand, while Kubernetes turns those patterns into composable runtime containers. Before choosing any pattern in Parts II–V, you need a firm grip on percentiles (`p95`/`p99`), compounding reliability, liveness vs. readiness probes, and idempotent retries under at-least-once delivery.

## Why it matters

Every architecture decision in fintech and banking systems is a trade-off between **latency**, **reliability**, and **correctness**. If your card-authorization dashboards only alert on mean latency, customers will suffer 2-second checkout stalls while your graphs look green. If you assume a payment queue delivers "exactly once" without designing idempotent handlers, a routine network timeout will double-debit a customer account. And if you wire readiness probes to external core-banking databases without thinking, a 3-second database blip will take down your entire mobile banking fleet.

---

## Chapter 1: Why patterns matter

### From algorithms to composable containers

Software engineering has repeatedly leveled up by turning hard-won tricks into named, reusable abstractions:

1. **Algorithms and data structures:** Instead of re-deriving quicksort or hash tables, engineers reason about `O(n log n)` and pick a standard library implementation.
2. **Object-oriented design patterns:** The 1994 _Design Patterns_ ("Gang of Four") book gave OOP developers a shared vocabulary (_Singleton_, _Adapter_, _Decorator_). Those patterns, however, were still _ideas_ you had to re-implement by hand in every language.
3. **Open source and container-native patterns:** Containerization changed the unit of reuse from a class or library to a **running process boundary**. An audit-log normalizer or a mutual-TLS sidecar can be built once, packaged as an OCI image, and dropped into any Kubernetes Pod regardless of whether the main ledger service is written in Go, Java, or Python.

### The value of a shared language

When an engineer says _"we have a scatter/gather tail-latency problem in transaction search"_ or _"put an ambassador in front of the sharded account cache,"_ teammates immediately understand:

- What the topology looks like,
- Why that shape was chosen over alternatives, and
- Which failure modes to watch for in production.

**The trap:** Treating patterns like a checklist. A pattern is a response to a specific constraint (memory ceiling, tail latency, independent compliance releases). Adding a pattern without the constraint just adds moving parts you have to page on at 3 AM.

---

## Chapter 2: Distributed system concepts to know first

### 1. APIs, RPCs, and partial failure

In a single process, calling `debitAccount(id, amount)` takes nanoseconds and either returns a value or crashes the process. Across a network, components interact through **APIs** and **Remote Procedure Calls (RPCs)** (HTTP/REST, gRPC). Network calls introduce **partial failure**: the client's transfer request can be lost on the way in, the payment server can crash mid-execution, or (most dangerously) the server can commit the debit to the ledger, only for the response packet to be dropped on the way back.

To the mobile banking app, a dropped response looks identical to a dropped request: a timeout. Every distributed pattern in this book exists to handle that ambiguity safely.

### 2. Latency and percentiles (`p50`, `p95`, `p99`)

**Averages hide the tail.** Suppose a card-authorization endpoint serves 100 requests: 99 complete in `10 ms`, and 1 hits a garbage-collection pause or lock contention and takes `2,000 ms`.

- The **mean** is `(99 * 10 + 2000) / 100 = 29.9 ms`, which looks completely healthy.
- The **p99** (99th percentile) is `2,000 ms`, meaning 1% of card swipes stall for 2 seconds.

Why does 1% matter so much? Because banking workflows fan out. If rendering a corporate treasury dashboard makes `50` parallel backend calls across accounts and FX feeds, the probability that _none_ of those 50 calls hits the slow 1% tail is `0.99^50 ≈ 60.5%`. Nearly **40% of dashboard loads** will experience the 2-second stall.

### 3. Reliability and compounding failure

**Reliability** is the probability that a system performs its intended function over a given period. Just like tail latency, failure probabilities compound when dependencies sit in series or parallel fan-out:

- If a consolidated balance check requires **all** `N` independent account shards to respond and each shard is `99%` available, overall availability is `0.99^N` (`90.4%` for `N = 10`, `60.5%` for `N = 50`).
- Conversely, **redundancy** (parallel replicas where _any one_ can answer) compounds availability in your favor: two independent `99%` replicas behind a load balancer give `1 - 0.01^2 = 99.99%` availability.

This is why later chapters care so deeply about **timeouts, partial results** (Ch. 8), and **per-shard replication** (Ch. 7).

### 4. Health checks: liveness vs. readiness

Kubernetes distinguishes two fundamentally different questions about a container:

| Probe                            | Question it answers                     | Action on failure                                   | Common mistake                                                                                          |
| -------------------------------- | --------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| **Readiness** (`readinessProbe`) | Can this Pod serve traffic _right now_? | Remove Pod IP from `Service` endpoints (no restart) | Checking external core-banking DBs: a brief DB blip marks _every_ Pod unready and drops the whole fleet |
| **Liveness** (`livenessProbe`)   | Is this process wedged or deadlocked?   | Kill and restart the container                      | Setting aggressive thresholds or checking slow dependencies, causing restart loops under load           |

Use `startupProbe` for slow-booting services (like loading fraud-scoring models or FX rate tables) so `livenessProbe` does not kill a container while it is still initializing.

### 5. Delivery semantics and idempotency

Network messaging systems offer three delivery guarantees:

- **At-most-once:** Fire and forget. Fast, no duplicates, but messages can be silently lost.
- **At-least-once:** Retry until acknowledged. Messages are never lost, but timeouts cause **duplicates**.
- **Effectively-once:** At-least-once delivery combined with **idempotent** processing so duplicates have no extra effect.

An operation is **idempotent** if running it multiple times leaves the system in the exact same state as running it once (`SET kyc_status = 'verified'` is idempotent; `balance = balance - 100` is not). To make non-idempotent money movement safe under retries, attach a client-generated **`idempotency_key`** and record it atomically in the same ledger transaction as the balance update. Never "check if key exists, then write in a separate step," which leaves a race window under concurrent retries.

### 6. Relational integrity, consistency, and orchestration

In a single SQL ledger database, foreign keys and ACID transactions enforce **relational integrity** immediately. Once you split data across microservices or shards (for example, separating Accounts from Card Transactions), you lose cross-node transactions and must choose between **strong consistency** (higher latency, blocked writes during partitions) and **eventual consistency** (higher availability, temporary stale reads, compensating reversal entries).

**Kubernetes** acts as the runtime substrate for all of this: you declare desired state (`replicas: 3`, probes, resource limits, volumes), and controllers continuously reconcile actual cluster state toward that declaration.

## How it shows up in Kubernetes

The sequence below shows how readiness gating and atomic idempotency keys protect a payment endpoint during a network timeout:

```mermaid
sequenceDiagram
  autonumber
  participant C as Banking App
  participant S as Payment API
  participant D as Ledger DB
  C->>S: POST /transfers (key=tx_901)
  S->>D: Atomic Tx: insert key + debit account
  D-->>S: Committed
  Note over C,S: Response lost or client times out
  C->>S: Retry POST /transfers (key=tx_901)
  S->>D: Key tx_901 already committed
  D-->>S: Return stored receipt (no-op)
  S-->>C: 200 OK (debited once)
```

_Atomic idempotency keys turn at-least-once network retries into effectively-once ledger transitions._

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: payment-api
spec:
  replicas: 3
  selector:
    matchLabels:
      app: payment-api
  template:
    metadata:
      labels:
        app: payment-api
    spec:
      containers:
        - name: api
          image: my-bank/payment-api:1.0.0
          ports:
            - containerPort: 8080
          startupProbe:
            httpGet:
              path: /health
              port: 8080
            failureThreshold: 12
            periodSeconds: 5
          readinessProbe:
            httpGet:
              path: /health/readiness
              port: 8080
            periodSeconds: 5
          livenessProbe:
            httpGet:
              path: /health/liveness
              port: 8080
            periodSeconds: 10
```

## Remember this

> - Patterns provide a **shared vocabulary** and **reusable container boundaries**: only apply them when you have the matching constraint.
> - **Averages lie:** always monitor `p95` and `p99`, and remember fan-out amplifies both tail latency and failure rates (`0.99^N`).
> - Keep **readiness probes** local to the process; never let an external dependency blip unready your entire fleet.
> - Default to **at-least-once delivery + atomic idempotency keys** for any money-moving or state-mutating operation.

## Related posts

- [Series Index](/posts/designing-distributed-systems/series-index)
- [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns) (Sidecar, Ambassador, and Adapter)
