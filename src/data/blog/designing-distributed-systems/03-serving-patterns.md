---
author: Anant Agarwal
pubDatetime: 2026-12-20T02:18:00Z
title: "03. Serving Patterns (Designing Distributed Systems, Part III)"
featured: false
draft: false
tags:
  - distributed-systems
  - kubernetes
  - sharding
  - serving-patterns
description: "Part III of Designing Distributed Systems (Chapters 6–10): replicated load-balanced services, sharded services, scatter/gather, FaaS, and ownership election."
---

**Previous:** [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns) | **Series:** [Series Index](/posts/designing-distributed-systems/series-index) | **Next:** [04. Batch Computational Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns)

## TL;DR

**Part III covers how to serve live requests across many machines:** start with **replicated load-balanced services** for stateless scale, move to **sharded services** (with consistent hashing and per-shard replicas) when data outgrows one machine, use **scatter/gather** when a query must scan every partition, adopt **FaaS** for bursty event glue, and use **ownership election** with leases and fencing tokens only when a singleton leader is strictly required.

---

## 1. Replicated load-balanced services (Chapter 6)

When a single server hits a CPU ceiling or becomes a single point of failure, run `N` identical, stateless copies behind a load balancer.

**Fintech example:** Your **FX quote and balance-inquiry API** serves 5,000 read requests per second from mobile banking clients. Each Pod holds zero local session state (reading signed JWTs and fetching balances from a shared store), so any replica can answer any request.

- **Stateless vs. session-tracked:** True stateless services keep session data in external stores (Redis, Postgres) or signed tokens. If legacy online-banking code stores session state in memory, you are forced into **sticky sessions** (cookie or IP affinity), which skews load across Pods and logs users out whenever a Pod restarts.
- **Readiness gating:** Every replica exposes `/health/readiness` so newly started or overloaded Pods stay out of the load-balancer rotation until ready.
- **Caching, SSL termination, and DoS defense:** Terminate TLS at the ingress/load-balancer layer, place a reverse-proxy cache in front of replicas to absorb repeated `GET /fx-rates` calls, and enforce per-IP or per-API-key rate limits at the edge so credential-stuffing or scraping spikes do not starve real customers.

**Trade-off:** Externalizing state pushes scaling pressure onto the shared database or cache, and cache TTL expirations can trigger stampedes unless you use jitter or request coalescing.

---

## 2. Sharded services (Chapter 7)

Replicating an in-memory cache across 10 nodes gives you 10x read throughput, **not** 10x memory: every node still tries to hold the whole dataset. When state or cache outgrows one machine, **shard** it.

**Fintech example:** Your bank caches real-time **available balances and daily card-spend counters** for 40 million accounts (500 GB total in RAM), while each cache node only has 64 GB of RAM.

### Sharding keys and consistent hashing

Pick a high-cardinality, evenly distributed **sharding key** such as `account_id` (not `branch_code` or `country_code`, where one major city dominates traffic).

Why **consistent hashing** instead of `hash(account_id) % N`? With modulo hashing, losing 1 shard out of 10 changes `N` from 10 to 9 and remaps **~90% of all accounts** simultaneously, causing a massive cache-miss storm against the core ledger database. Consistent hashing places shards (each represented by multiple virtual nodes for even balance) and keys onto a circular `[0, 2^32)` ring. Adding or removing a shard only moves `~1/N` of the accounts.

### Sharded replicated serving and hot shards

If each shard is a single Pod, losing one Pod drops `1/N` of your account cache. **Sharded replicated serving** backs each shard with 2 to 3 replicas behind a shard-local `Service`.

```mermaid
flowchart TB
  Router["Payment Router / Ambassador<br/>(Consistent Hash on account_id)"] -->|Shard 0| S0["Shard 0 Service"]
  Router -->|Shard 1| S1["Shard 1 Service"]
  S0 --> S0A["Shard 0 Replica A"]
  S0 --> S0B["Shard 0 Replica B"]
  S1 --> S1A["Shard 1 Replica A"]
  S1 --> S1B["Shard 1 Replica B"]
  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class Router,S0,S1 control;
  class S0A,S0B,S1A,S1B data;
```

_Consistent hashing routes each `account_id` to a specific shard, while per-shard replicas prevent a single Pod restart from dropping that partition._

Even with consistent hashing, real traffic is skewed: a **major merchant settlement account** (like a national airline or e-commerce giant on payday) creates a **hot shard** that saturates one Pod's CPU while other shards sit idle. Mitigate hot accounts with:

- A tiny **L1 in-memory cache** in the router/caller for top-N merchant read keys (even a 2-second TTL absorbs huge spikes),
- **Key salting** (`merchant_99#0..merchant_99#3`) to spread read counters across multiple shards, or
- Dynamic shard splitting on writable stores.

---

## 3. Scatter/gather (Chapter 8)

Some queries cannot be routed to a single shard because matching records could live anywhere.

**Fintech example:** A compliance analyst or customer searches **full-text transaction history** (`"coffee" OR "merchant_id:4821"`) across 5 years of transactions partitioned by month or customer range across 20 index shards.

In **scatter/gather**, a **root** node fans the query out to all `N` **leaf** shards in parallel, waits for their local top-K matches, and merges them into one ranked response.

```mermaid
flowchart LR
  Analyst["Compliance / Banking App"] --> Root["Search Root<br/>(Scatter + Merge)"]
  Root -->|Query| L0["Tx Shard 0 (2022)"]
  Root -->|Query| L1["Tx Shard 1 (2023)"]
  Root -->|Query| L2["Tx Shard 2 (2024)"]
  L0 -->|Top-20| Root
  L1 -->|Top-20| Root
  L2 -->|Timeout >150ms| Root
  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  classDef bad stroke-width:2px;
  class Root control;
  class L0,L1 data;
  class L2 bad;
```

_The search root fans out to all transaction shards in parallel and merges results within a strict deadline._

**The tail-latency trap:** Remember the math from [Part I](/posts/designing-distributed-systems/01-foundational-concepts). If each transaction shard has a `1%` chance of taking >500 ms (`p99`), fanning out to 50 shards means `1 - 0.99^50 ≈ 39.5%` of searches will wait on at least one slow shard.

**Rules for production scatter/gather:**

1. Enforce a **strict gather timeout** (e.g., 150 ms) at the root.
2. Return **partial results** (with a `"partial: true"` flag in the UI) if 49 of 50 shards reply in time rather than failing the whole search.
3. Replicate each leaf shard behind its own `Service` so a single Pod restart does not create a blind spot.

### Gather strategies and trade-offs

| Strategy           | How it gathers                                                                     | Fintech example                                                                                               | Trade-offs                                                                                                                |
| ------------------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| **Time-bound**     | Wait up to a fixed deadline (e.g., 150 ms) and merge whatever shards replied       | Customer transaction search across 20 yearly shards (mark `"partial: true"` if 1 shard times out)             | Predictable tail latency and high availability; callers must handle incomplete results                                    |
| **First response** | Return as soon as the fastest replica/provider answers (hedged or racing requests) | Querying 3 redundant FX-rate providers or 2 read-replica caches and taking the fastest valid quote            | Lowest possible latency (`min` instead of `max`); multiplies backend load by `N` and requires identical/stateless leaves  |
| **Quorum**         | Wait until `R` of `N` nodes agree or respond (e.g., majority `⌊N/2⌋ + 1`)          | Multi-region fraud-blocklist or replicated balance check requiring 2 of 3 replicas to confirm                 | Balances tail-latency tolerance against consistency; tolerates `N - R` slow/failed nodes, fails if fewer than `R` respond |
| **All**            | Block until every single leaf (`N` of `N`) responds or errors                      | Regulatory audit export or consolidated net-worth report where missing a single account shard is unacceptable | Guaranteed completeness; worst tail latency (slowest shard dictates response time) and lowest availability (`0.99^N`)     |

---

## 4. Functions and event-driven processing / FaaS (Chapter 9)

**FaaS** runs stateless functions on demand in response to HTTP requests or events, scaling from zero to many instances automatically.

**Fintech examples:**

- **OTP / 2FA dispatch:** Triggering an SMS or push approval code only when a high-risk wire transfer is initiated.
- **Webhook / response decorator:** Adding an HMAC signature header or normalizing a partner bank's JSON webhook payload before forwarding it to your core payment service.
- **New-account signup glue:** Reacting to an `account.opened` event to trigger welcome emails and referral credits asynchronously.

**Where it breaks:** Cold starts (hundreds of milliseconds when scaled to zero), no durable in-memory state (HSM connection pools or fraud feature caches get wiped), and **cost under sustained load**. Paying per-invocation for a 2,000 RPS card-authorization endpoint is far more expensive than running a replicated `Deployment`.

---

## 5. Ownership election / leader election (Chapter 10)

When you run 3 replicas of a singleton controller for high availability, you need **at most one** active leader at a time.

**Fintech example:** Your **ACH / SWIFT batch settlement coordinator** wakes up every 15 minutes to sweep pending clearing batches and submit a settlement file to the central clearinghouse. If two replicas run simultaneously, you submit duplicate settlement files; if you run only one replica (`replicas: 1`), a node drain leaves settlement stuck.

```mermaid
sequenceDiagram
  autonumber
  participant A as Settlement Pod A
  participant B as Settlement Pod B
  participant L as Lease Store (DB / etcd)
  A->>L: Acquire Lease (TTL 15s)
  L-->>A: Granted (Holder=A, epoch=41)
  B->>L: Try Acquire
  L-->>B: Denied (Holder=A)
  A->>L: Renew Lease (every 5s)
  Note over A: Pod A crashes or freezes
  Note over L: Lease expires after 15s
  B->>L: Acquire Lease
  L-->>B: Granted (Holder=B, epoch=42)
```

_Time-bounded leases ensure a crashed settlement coordinator automatically yields ownership to a standby replica with a higher fencing token._

1. **First question:** Do you _actually_ need leader election, or can the work be pulled idempotently from a [work queue](/posts/designing-distributed-systems/04-batch-computational-patterns) or run as a Kubernetes `CronJob` (`concurrencyPolicy: Forbid`)?
2. **Leases, not permanent locks:** Candidates race to acquire a time-bounded **lease** in a strongly consistent store (such as your primary SQL database or `etcd`). Avoid async-replicated Redis locks (`SET NX PX`), where a primary failover can lose an acknowledged lock and elect two leaders. The leader renews every `5s` (for a `15s` TTL); if it crashes, a standby takes over after the TTL expires.
3. **Fencing against split-brain:** If Pod A freezes (long GC pause) and wakes up after its lease expired, two leaders can briefly coexist. Always pass a monotonically increasing **fencing token** (`epoch`) when writing settlement batches so the ledger rejects stale writes from epoch `41` once epoch `42` has been issued.
4. **Database lease table (keeps business apps portable):** You rarely want core banking code tightly coupled to cluster-orchestrator APIs. A small `leader_leases` table in your primary SQL database works identically in local dev, VMs, and multi-region clusters, and enforces fencing right alongside your ledger writes:

```sql
UPDATE leader_leases
SET holder_id  = :my_id,
    expires_at = NOW() + INTERVAL '15 seconds',
    epoch      = epoch + 1
WHERE lock_name = 'ach-settlement'
  AND (holder_id = :my_id OR expires_at < NOW())
RETURNING epoch;
```

## Kubernetes example: sharded account cache

A `StatefulSet` with a headless `Service` (`clusterIP: None`) gives each shard a deterministic DNS identity (`balance-shard-0.balance-shard`, `balance-shard-1.balance-shard`, `balance-shard-2.balance-shard`) for consistent-hashing routers:

```yaml
apiVersion: v1
kind: Service
metadata:
  name: balance-shard
spec:
  clusterIP: None
  selector:
    app: balance-shard
  ports:
    - port: 6379
---
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: balance-shard
spec:
  serviceName: balance-shard
  replicas: 3
  selector:
    matchLabels:
      app: balance-shard
  template:
    metadata:
      labels:
        app: balance-shard
    spec:
      containers:
        - name: redis
          image: redis:7-alpine
          ports:
            - containerPort: 6379
```

## Modern context

In Kubernetes, **Gateway API** (`HTTPRoute`, `Gateway`) is succeeding `Ingress` for traffic routing and canary splits, **Knative Serving** and **KEDA** power FaaS and scale-to-zero, and **Redis Cluster / Valkey** and managed search engines automate sharding and scatter/gather.

## Remember this

> - **Replicated** = scale stateless throughput; **Sharded** = scale stateful capacity with **consistent hashing** (never `hash % N`).
> - **Hot shards** (like major merchant payout accounts) require L1 caching, key salting, or dynamic splitting.
> - **Scatter/gather** = fast parallel fan-out, but **tail latency dominates** (`1 - 0.99^N`): enforce tight timeouts and return partial results.
> - **FaaS** = spiky event glue (2FA, webhooks); move to replicated Pods under steady high QPS.
> - **Leader election** = last resort; use time-bounded **leases + monotonic fencing tokens** (such as a SQL `leader_leases` table) to prevent duplicate settlement writes without coupling business code to Kubernetes.

## Related posts

- [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns) (Ambassador proxies often front sharded services)
- [04. Batch Computational Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns) (asynchronous work queues and batch pipelines)
