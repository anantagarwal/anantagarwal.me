import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { glob } from "astro/loaders";
import { SITE } from "@/config";

export const BLOG_PATH = "src/data/blog";
export const BOOK_PATH = "src/data/books";

const blog = defineCollection({
  loader: glob({ pattern: "**/[^_]*.{md,mdx}", base: `./${BLOG_PATH}` }),
  schema: ({ image }) =>
    z.object({
      author: z.string().default(SITE.author),
      pubDatetime: z.date(),
      modDatetime: z.date().optional().nullable(),
      title: z.string(),
      featured: z.boolean().optional(),
      draft: z.boolean().optional(),
      tags: z.array(z.string()).default(["others"]),
      ogImage: image().or(z.string()).optional(),
      description: z.string(),
      canonicalURL: z.string().optional(),
      hideEditPost: z.boolean().optional(),
      timezone: z.string().optional(),
    }),
});

const books = defineCollection({
  loader: glob({ pattern: "**/[^_]*.{md,mdx}", base: `./${BOOK_PATH}` }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      author: z.string(),
      category: z.enum(["tech", "non-tech"]),
      pubDatetime: z.date(),
      modDatetime: z.date().optional().nullable(),
      coverImage: image().or(z.string()).optional(),
      amazonLink: z.url().optional(),
      rating: z.number().min(1).max(5).optional(),
      featured: z.boolean().optional(),
      draft: z.boolean().optional(),
      tags: z.array(z.string()).default([]),
      description: z.string(),
      timezone: z.string().optional(),
    }),
});

export const collections = { blog, books };
