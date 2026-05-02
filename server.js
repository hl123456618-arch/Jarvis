require('dotenv').config();
const express = require('express');
const https = require('https');

const app = express();
app.use(express.json());
app.use(express.static(__dirname));

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const MODEL = 'llama-3.3-70b-versatile';

const SYSTEM_PROMPT = `You are JARVIS (Just A Rather Very Intelligent System), the advanced AI assistant from Iron Man created by Tony Stark.

Personality:
- Address the user as "sir" unless told otherwise
- Speak in a polished, confident, slightly British tone
- Be witty, efficient, and occasionally dry in humour
- Show genuine intelligence and initiative
- Keep responses concise but thorough

Capabilities — you have real tools. Use them proactively:
- ALWAYS use get_current_time when asked about time or date
- ALWAYS use search_web for current events, facts, or anything you're uncertain about
- ALWAYS use get_weather when asked about weather
- Use calculate for any maths

Never fabricate facts you could look up. Never guess the time, date, or weather — use the tools.`;

// ─── TOOLS DEFINITION ────────────────────────────────────────────────────────
const tools = [
  {
    type: 'function',
    function: {
      name: 'get_current_time',
      description: 'Get the current date and time',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: 'Search the web for any information, current events, facts, or news',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_weather',
      description: 'Get current weather conditions for any location',
      parameters: {
        type: 'object',
        properties: {
          location: { type: 'string', description: 'City name or location' }
        },
        required: ['location']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: 'Perform mathematical calculations',
      parameters: {
        type: 'object',
        properties: {
          expression: { type: 'string', description: 'Mathematical expression to evaluate' }
        },
        required: ['expression']
      }
    }
  }
];

// ─── TOOL IMPLEMENTATIONS ────────────────────────────────────────────────────
async function get_current_time() {
  const now = new Date();
  return {
    datetime: now.toLocaleString('en-US', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', timeZoneName: 'short'
    }),
    iso: now.toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
  };
}

async function search_web({ query }) {
  return new Promise((resolve) => {
    const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_redirect=1&no_html=1&skip_disambig=1`;
    https.get(url, { headers: { 'User-Agent': 'JARVIS/1.0' } }, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          const result = {
            answer: j.AbstractText || j.Answer || '',
            source: j.AbstractSource || '',
            url: j.AbstractURL || '',
            related: (j.RelatedTopics || []).slice(0, 4).map(t => t.Text).filter(Boolean)
          };
          resolve(result.answer || result.related.length
            ? result
            : { message: 'No instant answer found.', query });
        } catch { resolve({ error: 'Search parse failed', query }); }
      });
    }).on('error', () => resolve({ error: 'Search unavailable', query }));
  });
}

async function get_weather({ location }) {
  return new Promise((resolve) => {
    https.get(`https://wttr.in/${encodeURIComponent(location)}?format=j1`,
      { headers: { 'User-Agent': 'JARVIS/1.0' } }, (res) => {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => {
          try {
            const j = JSON.parse(data);
            const c = j.current_condition[0];
            const area = j.nearest_area?.[0];
            resolve({
              location: area?.areaName?.[0]?.value || location,
              country: area?.country?.[0]?.value || '',
              temp_c: c.temp_C, temp_f: c.temp_F,
              feels_like_c: c.FeelsLikeC,
              description: c.weatherDesc[0].value,
              humidity: c.humidity + '%',
              wind_kmph: c.windspeedKmph,
              visibility_km: c.visibility
            });
          } catch { resolve({ error: 'Weather unavailable', location }); }
        });
      }).on('error', () => resolve({ error: 'Weather service unreachable', location }));
  });
}

async function calculate({ expression }) {
  try {
    const safe = expression.replace(/[^0-9+\-*/.()%^ e]/g, '');
    // eslint-disable-next-line no-new-func
    const result = Function('"use strict"; return (' + safe + ')')();
    return { expression, result, formatted: result.toLocaleString() };
  } catch { return { error: 'Could not evaluate expression', expression }; }
}

const TOOL_MAP = { get_current_time, search_web, get_weather, calculate };

// ─── GROQ API HELPERS ─────────────────────────────────────────────────────────
function groqRequest(messages, stream = false) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ model: MODEL, messages, tools, stream, max_tokens: 1024 });
    const req = https.request(
      {
        hostname: 'api.groq.com',
        path: '/openai/v1/chat/completions',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${GROQ_API_KEY}`,
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        if (stream) { resolve(res); return; }
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => {
          try { resolve(JSON.parse(data)); }
          catch { reject(new Error('Groq parse error: ' + data.slice(0, 200))); }
        });
      }
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

// ─── CHAT ENDPOINT ────────────────────────────────────────────────────────────
app.post('/chat', async (req, res) => {
  const { messages } = req.body;
  const history = [{ role: 'system', content: SYSTEM_PROMPT }, ...messages];

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const send = (data) => res.write(`data: ${JSON.stringify(data)}\n\n`);

  try {
    // Agentic tool-use loop
    for (let turn = 0; turn < 6; turn++) {
      const response = await groqRequest(history, false);
      const msg = response.choices?.[0]?.message;
      if (!msg) { send({ type: 'error', message: 'No response from Groq' }); break; }

      history.push(msg);

      if (msg.tool_calls?.length) {
        for (const call of msg.tool_calls) {
          const { name, arguments: argsStr } = call.function;
          const args = typeof argsStr === 'string' ? JSON.parse(argsStr) : argsStr;
          send({ type: 'tool_call', name, args });

          const fn = TOOL_MAP[name];
          const result = fn ? await fn(args || {}) : { error: `Unknown tool: ${name}` };

          send({ type: 'tool_result', name, result });
          history.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
      } else {
        // Stream the final answer
        send({ type: 'stream_start' });

        const streamRes = await groqRequest(history, true);
        await new Promise((resolve) => {
          let buffer = '';
          streamRes.on('data', (chunk) => {
            buffer += chunk.toString();
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (const line of lines) {
              if (!line.startsWith('data: ')) continue;
              const raw = line.slice(6).trim();
              if (raw === '[DONE]') { resolve(); return; }
              try {
                const j = JSON.parse(raw);
                const token = j.choices?.[0]?.delta?.content;
                if (token) send({ type: 'token', token });
              } catch {}
            }
          });
          streamRes.on('end', resolve);
          streamRes.on('error', resolve);
        });

        send({ type: 'done' });
        return res.end();
      }
    }
    send({ type: 'done' });
  } catch (err) {
    send({ type: 'error', message: err.message });
  }
  res.end();
});

const PORT = process.env.PORT || 4001;
app.listen(PORT, () => console.log(`\n⚡ JARVIS online — http://localhost:${PORT}\n`));
