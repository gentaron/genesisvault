import type { VercelRequest, VercelResponse } from '@vercel/node';
import fs from 'fs/promises';
import path from 'path';
import { parse } from 'yaml';
import { commerce, isFreeArticle } from '../_lib/commerce';
import { hmacVerify } from '../_lib/paywall';

const POSTS_DIR = path.join(process.cwd(), 'src/content/posts');

function extractMarkdownBody(raw: string): string {
  const fmEnd = raw.indexOf('---', raw.indexOf('---') + 3);
  if (fmEnd === -1) return raw;
  return raw.substring(fmEnd + 3).trim();
}

function simpleMarkdownToHtml(md: string): string {
  let html = md.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\n\n+/g, '</p><p>');
  html = '<p>' + html + '</p>';
  html = html.replace(/<p><\/p>/g, '');
  html = html.replace(/<p>(<h[23]>)/g, '$1');
  html = html.replace(/(<\/h[23]>)<\/p>/g, '$1');
  html = html.replace(/\n/g, '<br>');
  return html;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { slug } = req.query;
  if (!slug || typeof slug !== 'string') {
    return res.status(400).json({ error: 'Missing slug' });
  }

  try {
    res.setHeader('Cache-Control', 'private, no-store');
    const files = (await fs.readdir(POSTS_DIR)).filter((f) => /\.mdx?$/.test(f));
    const published = [];
    for (const file of files) {
      const source = await fs.readFile(path.join(POSTS_DIR, file), 'utf8');
      const header = source.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
      if (!header) continue;
      const meta = parse(header[1]);
      const date = Date.parse(meta.date);
      if (meta.draft || !Number.isFinite(date)) continue;
      published.push({ file, date, slug: String(meta.slug ?? file.replace(/\.mdx?$/, '')) });
    }
    published.sort((a, b) => b.date - a.date || b.slug.localeCompare(a.slug, 'en'));
    const index = published.findIndex((item) => item.slug === slug);
    if (index < 0) return res.status(404).send('Not found');
    const postFile = published[index].file;
    if (!isFreeArticle(index) && !hmacVerify(req.headers.cookie).valid) {
      res.setHeader('Content-Type', 'text/plain');
      if (commerce.paywallSalesOpen) {
        res.setHeader('WWW-Authenticate', 'X-Payment realm="USDC" price="3" chain="ethereum"');
      }
      return res
        .status(402)
        .send(commerce.paywallSalesOpen ? 'Payment required' : 'Members only. Sales are paused.');
    }

    const raw = await fs.readFile(path.join(POSTS_DIR, postFile), 'utf-8');
    const body = extractMarkdownBody(raw);
    const html = simpleMarkdownToHtml(body);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    return res.status(200).send(html);
  } catch (err) {
    console.error('Article endpoint error:', err);
    return res.status(500).json({ error: 'Failed to load article' });
  }
}
