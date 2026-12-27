/**
 * Content Research Module
 * Uses free, no-API-key public APIs from the public-apis list to research
 * topics for faceless video content on the sociallyinfo channel.
 *
 * Sources:
 *   - Wikipedia REST API (free, no key) — encyclopedic context
 *   - Free Dictionary API (free, no key) — definitions and phonetics
 *   - ContextFetch MCP (free, no key) — web search via MCP
 *   - Local knowledge base — curated topic templates for faceless video
 */

const https = require('https');
const http = require('http');

function fetchJSON(url, { timeout = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': 'YouTube-Automation-Agent/3.0' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.setTimeout(timeout, () => { req.destroy(); reject(new Error(`Timeout for ${url}`)); });
  });
}

/**
 * Get a Wikipedia summary for a topic.
 * Returns { title, extract, url } or null on failure.
 */
async function wikipediaSummary(topic) {
  try {
    const clean = topic.replace(/[^a-zA-Z0-9\s]/g, '').trim().replace(/\s+/g, '_');
    const data = await fetchJSON(`https://en.wikipedia.org/api/rest_v1/page/summary/${clean}`);
    if (data && data.extract) {
      return {
        title: data.title || clean,
        extract: data.extract,
        url: data.content_urls?.desktop?.page || `https://en.wikipedia.org/wiki/${clean}`,
      };
    }
  } catch { /* Wikipedia may be unreachable */ }
  return null;
}

/**
 * Get dictionary definitions for a term.
 * Returns { definitions: [{definition, partOfSpeech}] } or null.
 */
async function dictionaryLookup(term) {
  try {
    const data = await fetchJSON(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(term)}`);
    if (Array.isArray(data) && data.length > 0) {
      const defs = [];
      for (const entry of data) {
        for (const meaning of entry.meanings || []) {
          for (const d of meaning.definitions || []) {
            defs.push({ definition: d.definition, partOfSpeech: meaning.partOfSpeech });
          }
        }
      }
      return { definitions: defs.slice(0, 5) };
    }
  } catch { /* Dictionary API may be unreachable */ }
  return null;
}

/**
 * Research a topic using free APIs. Returns a research object with
 * context that the script composer can use.
 */
async function researchTopic(topic) {
  const [wiki, dict] = await Promise.all([
    wikipediaSummary(topic),
    dictionaryLookup(topic.split(' ')[0]),
  ]);

  return {
    topic,
    wikipedia: wiki,
    dictionary: dict,
    researchedAt: new Date().toISOString(),
  };
}

/**
 * Curated topic templates for faceless documentary-style videos.
 * These are designed for the sociallyinfo channel's "global insights,
 * tech, trends, and data" focus with "zero fluff" storytelling.
 */
const TOPIC_TEMPLATES = [
  // Tech & Innovation
  'The hidden power of patience',
  'How small habits create massive results',
  'The science of deep focus',
  'Why most predictions fail',
  'The quiet rise of edge computing',
  'What data actually knows about you',
  'The myth of overnight success',
  'How algorithms shape our choices',
  'The forgotten history of the internet',
  'Why we underestimate compound growth',

  // Global Insights
  'How global supply chains really work',
  'The hidden cost of fast fashion',
  'What cities reveal about progress',
  'The unseen world of container shipping',
  'How energy transitions actually happen',
  'The truth about global migration',
  'What dams do to rivers',
  'The real story behind stock markets',
  'How weather shapes economies',
  'The hidden infrastructure of the internet',

  // Trends & Data
  'What the data says about happiness',
  'How prediction markets work',
  'The surprising science of trust',
  'Why trends spread faster than truth',
  'How small changes shift entire systems',
  'The hidden patterns in everyday decisions',
  'What makes ideas go viral',
  'The real cost of convenience',
  'How randomness shapes our lives',
  'Why we remember the wrong things',

  // Deep Analysis
  'The hidden mechanics of motivation',
  'How the brain builds habits',
  'What makes a story unforgettable',
  'The unseen power of constraints',
  'Why expert predictions go wrong',
  'How complexity hides simplicity',
  'The quiet power of patience',
  'What data reveals about human nature',
  'How systems think about the future',
  'The hidden rules of progress',
];

/**
 * Generate a topic suggestion. If a seed topic is provided, research it.
 * Otherwise, pick a template topic (optionally seeded by an index or random).
 */
async function suggestTopic(seed) {
  if (seed && seed.trim()) {
    const research = await researchTopic(seed.trim());
    return { topic: seed.trim(), research };
  }
  // Pick a topic — if an index is provided, use it; otherwise random
  const idx = Math.floor(Math.random() * TOPIC_TEMPLATES.length);
  const topic = TOPIC_TEMPLATES[idx];
  const research = await researchTopic(topic);
  return { topic, research };
}

module.exports = {
  wikipediaSummary,
  dictionaryLookup,
  researchTopic,
  suggestTopic,
  TOPIC_TEMPLATES,
};
