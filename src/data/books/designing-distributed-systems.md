---
title: "Designing Distributed Systems (2nd Edition)"
author: "Brendan Burns"
category: "tech"
pubDatetime: 2026-12-20T02:08:00Z
description: "A practical field guide to repeatable patterns for building scalable, reliable distributed systems on Kubernetes, from single-node container patterns to multi-node serving, batch pipelines, and AI inference."
coverImage: "../../assets/books/designing-distributed-systems.jpg"
amazonLink: "https://amzn.in/d/0e2VfVSl"
tags: ["distributed-systems", "kubernetes", "architecture", "system-design"]
draft: false
---

> **Deep-Dive Series**: Read my full 7-part engineering study notes with fintech examples, Kubernetes manifests, and architecture diagrams starting at the [Designing Distributed Systems Series Index](/posts/designing-distributed-systems/series-index).

## The Core Idea

Building distributed software is hard because networks fail, machines restart, and traffic spikes without warning. Brendan Burns argues that you do not need to invent custom architecture for every new service. Just as object-oriented programming grew a shared vocabulary of design patterns, cloud-native systems built on containers and Kubernetes share a small set of repeatable building blocks.

The book groups these building blocks into three layers: patterns that run inside a single machine (combining helper containers with your main app), patterns for serving live user traffic across many machines, and patterns for running background batch jobs. The 2024 second edition also adds modern chapters on observability, AI model serving, and common failure modes in production.

Instead of treating Kubernetes YAML as the goal, the book uses it as a concrete way to show how small, reusable components compose into reliable systems.

## Key Takeaways

### Single-Node Container Patterns

You can add capabilities to an application without changing its source code by running a second container alongside it in the same Kubernetes Pod (a group of containers that share a network address and local disk). Burns separates these helpers by their job: a **sidecar** extends the main app (for example, adding HTTPS encryption to an older service), an **ambassador** proxies outbound traffic (for example, hiding a sharded database behind a single local address), and an **adapter** reshapes the app's output to match a standard format (for example, turning custom app logs into a format your monitoring tool expects).

For example, if you run a legacy web app that only speaks plain HTTP, you can attach an Nginx sidecar container in the same Pod to handle TLS certificates and encrypted traffic while leaving the legacy binary untouched.

### Scaling Live Traffic: Replication, Sharding, and Scatter/Gather

When one server cannot handle the load, you scale out using three core serving patterns. **Replicated services** run identical stateless copies behind a load balancer so any copy can answer any request. **Sharded services** split data across partitions using a key (like user ID) when the dataset is too large to fit on one machine. **Scatter/gather** sends one request to many leaf nodes in parallel and merges their answers into a single response.

For example, a document search engine uses scatter/gather: the root node fans a query out to 20 index shards at once and combines the top hits, which means overall response time is limited by the slowest shard (tail latency).

### Event-Driven and Coordinated Batch Work

Background jobs like video encoding or nightly analytics do not need a user waiting on an HTTP response. Burns shows how **work queues** decouple producers from workers so you can scale workers up or down based on queue depth, and how **event-driven pipelines** chain small stages (copying, filtering, splitting, merging) over a message broker. When parallel workers must finish before the next step starts, **coordinated batch** patterns like join (waiting for all tasks) and reduce (combining partial results) keep the workflow consistent.

For example, a user signup flow can drop an event onto a queue so separate workers send a welcome email, provision a workspace, and update analytics independently without slowing down the signup button.

### Reliability, Observability, and Common Failure Modes

Distributed systems rarely fail in one clean way. Burns emphasizes designing for **idempotency** (making an operation safe to run more than once without corrupting data), watching **percentiles** like p99 latency instead of averages, and using **ownership election** (leases) when only one instance should hold a lock at a time. He also catalogs recurring production traps such as the thundering herd (thousands of clients retrying at the exact same second) and missing alerts when a broken service silently stops reporting errors.

For example, if a payment webhook is delivered twice because of a network timeout, an idempotency key ensures the customer is charged once instead of twice.

### Serving AI Models as Distributed Systems

The second edition applies these same distributed patterns to AI inference. Hosting large models introduces heavy memory requirements, GPU scheduling constraints, and high per-request latency, which makes caching, request batching, and model sharding across multiple nodes essential.

For example, adding a semantic cache or retrieval step (RAG) in front of a model server reduces expensive GPU calls in the same way an HTTP cache protects a traditional database.

## Who Should Read It

Read this book if you are a backend or platform engineer who already knows basic container concepts and wants a clear, practical catalog of how real distributed systems are structured on Kubernetes. Skip it if you want deep mathematical proofs of consensus algorithms (like Paxos or Raft) or step-by-step instructions on administering a Kubernetes cluster.

## Action Plan

### Start This Week

- **Separate one helper concern into a sidecar or adapter**: Pick a service where logging, metrics formatting, or TLS termination is tangled into application code, and sketch how a separate container in the same Pod would handle it. You know it worked when you can upgrade the helper configuration without rebuilding the app image.
- **Add idempotency to one retryable endpoint**: Audit your async workers or webhook handlers for operations that run on at-least-once delivery, and add a deduplication key before writing state. You know it worked when replaying the same message twice produces one database record instead of two.
- **Check p95 and p99 latency on your slowest endpoint**: Open your metrics dashboard and compare average latency against the 99th percentile on a fan-out or database-heavy route. You know it worked when you identify at least one tail-latency bottleneck hidden by the average.

### Keep In Practice

- **Classify every new service by pattern**: Before writing infrastructure for a new feature, name whether it is replicated, sharded, scatter/gather, or a work queue, and list its main failure mode (such as hot shards or queue backlogs).
- **Review retry and timeout behavior together**: Whenever you add a client retry, verify that jittered backoff and server-side timeouts are configured so a brief outage does not trigger a thundering herd.
- **Keep observability adapters consistent**: Ensure every new service exposes logs, metrics, and health checks in your team's standard format before shipping it to production.
