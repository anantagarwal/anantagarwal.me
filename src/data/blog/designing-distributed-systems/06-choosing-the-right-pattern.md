---
author: Anant Agarwal
pubDatetime: 2026-12-20T02:21:00Z
title: "06. Capstone: Choosing the Right Pattern (Designing Distributed Systems)"
featured: false
draft: false
tags:
  - distributed-systems
  - kubernetes
  - architecture
  - cheat-sheet
description: "A decision guide, one-line cheat sheet, and composition playbook for choosing and combining the distributed system patterns in Brendan Burns' Designing Distributed Systems."
---

**Previous:** [05. Universal Concepts](/posts/designing-distributed-systems/05-universal-concepts) | **Series:** [Series Index](/posts/designing-distributed-systems/series-index)

## TL;DR

No real banking or fintech platform uses just one distributed pattern in isolation. You start with the simplest pattern that solves today's bottleneck (usually a replicated stateless service or a single work queue) and compose single-node helpers, sharding, scatter/gather, or coordination only when a concrete constraint demands it. This capstone is my quick-reference decision table and cheat sheet for the entire book.

## Decision guide: "My problem is..."

| My problem is...                                                                     | Use this pattern                           | Post to read                                                                               |
| ------------------------------------------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Add mTLS, dynamic wire limits, or debugging without changing ledger code             | **Sidecar**                                | [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns)   |
| Hide sharded caches, 10% fraud-model splits, or DB cred brokering behind `localhost` | **Ambassador**                             | [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns)   |
| Normalize third-party core-banking metrics, masked audit logs, or health checks      | **Adapter**                                | [02. Single-Node Patterns](/posts/designing-distributed-systems/02-single-node-patterns)   |
| Scale a stateless FX-quote or balance API horizontally and survive restarts          | **Replicated load-balanced service**       | [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)           |
| Account-balance cache outgrows one node's RAM or disk                                | **Sharded service (consistent hashing)**   | [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)           |
| Shard outages hurt availability, or one merchant payout account is hot               | **Replicated shards + hot-key mitigation** | [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)           |
| A compliance or customer transaction search must scan all partitions fast            | **Scatter/gather**                         | [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)           |
| Bursty OTP/2FA triggers or webhook decorators needing scale-to-zero                  | **FaaS / event functions**                 | [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)           |
| Multiple HA replicas, but only one may submit an ACH/SWIFT settlement batch          | **Ownership election (leases + fencing)**  | [03. Serving Patterns](/posts/designing-distributed-systems/03-serving-patterns)           |
| Slow KYC OCR or PDF statement generation should not block HTTP requests              | **Work queue system**                      | [04. Batch Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns) |
| Multiple teams react independently to `account.created` or payment events            | **Event-driven pipeline + pub/sub**        | [04. Batch Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns) |
| Parallel end-of-day reconciliation workers must finish before summing payouts        | **Coordinated batch (Join / Reduce)**      | [04. Batch Patterns](/posts/designing-distributed-systems/04-batch-computational-patterns) |
| Serving fraud-detection or AML compliance LLMs with GPUs and RAG                     | **AI inference + caching + RAG**           | [05. Universal Concepts](/posts/designing-distributed-systems/05-universal-concepts)       |

## One-line cheat sheet

- **Sidecar / Ambassador / Adapter:** Helper containers in the same Pod that extend the app, proxy outbound topology, or normalize telemetry/health.
- **Replicated load-balanced service:** `N` identical stateless Pods behind a load balancer with readiness probes, caching, and rate limits.
- **Sharded service:** Partition state by a high-cardinality key (`account_id`) with consistent hashing; add per-shard replicas for HA and L1 caching/salting for hot keys.
- **Scatter/gather:** Parallel fan-out from root to leaves and merge back, bounded by strict timeouts because tail latency dominates.
- **FaaS:** Ephemeral event-triggered functions scaling from zero; best for spiky glue (2FA, webhooks), not steady high QPS.
- **Ownership election:** Time-bounded leases (`etcd` / Kubernetes `Lease`) + fencing tokens when a singleton leader is unavoidable.
- **Work queue & event-driven pipelines:** Durable queues and pub/sub stages (_copier, filter, splitter, sharder, merger_) with idempotent workers, work stealing, priority lanes, and DLQs.
- **Coordinated batch:** _Join_ barrier (wait for all `N` workers) + _Reduce_ (aggregate `part-0..part-(N-1)`).
- **Observability & failures:** Metrics (_what/when_), traces (_where_), logs (_why_), jittered retries, deadline propagation, N/N-1 versioning, and timeouts on "optional" calls.

## How patterns compose in real systems

Real banking architectures layer these patterns together. For example, a high-scale payments and transaction-search platform combines replicated serving, single-node helpers, sharded/replicated data, scatter/gather, and coordinated background queues:

```mermaid
flowchart LR
  Edge["Load Balancer<br/>(Replicated Payment API)"] --> Amb["Ambassador<br/>(Shard / Canary Router)"]
  Edge -.-> Adp["Adapter<br/>(/metrics + Audit Logs)"]
  Amb --> Root["Scatter/Gather Root<br/>(Tx Search)"]
  Root --> S0["Account Shard 0<br/>(Replicated)"]
  Root --> S1["Account Shard 1<br/>(Replicated)"]
  Queue["Work Queue<br/>(Async Settlements)"] --> Leader["Settlement Coordinator<br/>(Lease Election)"]
  Leader --> S0
  Leader --> S1
  classDef control stroke-width:2px;
  classDef data stroke-width:2px;
  class Edge,Amb,Root,Leader control;
  class S0,S1,Queue data;
```

_Real banking systems compose replicated serving, single-node helpers, sharded/replicated data, scatter/gather, and coordinated background queues._

Across every composition, **Part V** (Observability + Failure Patterns) is non-negotiable: propagate `traceparent` and deadlines across every hop, add jitter to every retry, and isolate every "optional" dependency.

## Wrapping up the book

In the book's conclusion, Brendan Burns emphasizes that the real payoff of distributed patterns is **composability and shared understanding**. Just as engineers do not re-invent linked lists or HTTP parsers, cloud-native teams should not re-invent leader election, sharded proxies, or work-queue plumbing from scratch: we should assemble proven, small building blocks and spend our energy on domain problems.

If you want to go deeper from here:

- _Designing Data-Intensive Applications_ by Martin Kleppmann (storage, replication, and consensus internals)
- _Site Reliability Engineering_ (Google SRE book) (SLOs, alerting, and incident response)
- _Kubernetes: Up and Running_ by Brendan Burns, Joe Beda, and Kelsey Hightower (cluster fundamentals)
