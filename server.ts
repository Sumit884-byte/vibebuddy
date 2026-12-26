import 'dotenv/config';
import express, {type Request, type Response} from 'express';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {GoogleGenAI} from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error(
      'GEMINI_API_KEY is not configured in Settings > Secrets. Add it to enable live replies.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {headers: {'User-Agent': 'aistudio-build'}},
  });
}

function formatApiError(err: unknown): {status: number; message: string} {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('GEMINI_API_KEY is not configured')) {
    return {status: 503, message: raw};
  }
  if (raw.includes('API_KEY_INVALID') || raw.includes('PERMISSION_DENIED') || raw.includes('403')) {
    return {
      status: 403,
      message: 'API key was rejected. Please verify your key in Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Rate limit or quota reached. Please try again in a moment.',
    };
  }
  return {status: 500, message: raw || 'Unexpected server error while contacting the model.'};
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function startServer() {
  const app = express();
  app.use(express.json({limit: '2mb'}));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      server: 'vibebuddy-expansion-studio',
      model: 'gemini-helium',
      configured: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  // Live Companion Orb conversation endpoint
  app.post('/api/companion/chat', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
      const {
        message,
        history = [],
        wakeName = 'Buddy',
        language = 'Auto-detect',
        fastMode = false,
      } = req.body as {
        message?: string;
        history?: Array<{role: 'user' | 'assistant'; text: string}>;
        wakeName?: string;
        language?: string;
        fastMode?: boolean;
      };

      const trimmed = typeof message === 'string' ? message.trim() : '';
      if (!trimmed) {
        res.status(400).json({error: 'Message text is required.'});
        return;
      }

      const ai = getGeminiClient();
      const langRule =
        language && language !== 'Auto-detect'
          ? `Always reply strictly in ${language}, matching the user's selected reply-language lock.`
          : 'Reply in the same language the user just spoke.';

      const systemInstruction = [
        `You are ${wakeName}, a calm, sharp, local-first voice companion running inside VibeBuddy.`,
        'Keep responses natural and conversational for spoken playback (1-3 crisp sentences, no markdown tables, no code fences unless explicitly asked).',
        langRule,
      ].join(' ');

      const contextLines = Array.isArray(history)
        ? history
            .slice(-8)
            .filter((h) => h && typeof h.text === 'string' && h.text.trim())
            .map((h) => `${h.role === 'user' ? 'User' : wakeName}: ${h.text.trim()}`)
            .join('\n')
        : '';

      const promptInput = contextLines
        ? `Recent conversation:\n${contextLines}\n\nUser: ${trimmed}\n${wakeName}:`
        : trimmed;

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: promptInput,
        system_instruction: systemInstruction,
        generation_config: {
          thinking_level: fastMode ? 'minimal' : 'low',
        },
        store: false,
      });

      const reply = interaction.output_text?.trim();
      if (!reply) {
        res.status(502).json({error: 'Model returned an empty response.'});
        return;
      }

      res.json({
        reply,
        elapsedMs: Date.now() - startedAt,
        model: 'gemini-helium',
      });
    } catch (err) {
      const {status, message} = formatApiError(err);
      res.status(status).json({error: message});
    }
  });

  // Meeting Mode wake-name Q&A endpoint
  app.post('/api/meeting/query', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
      const {
        transcript = '',
        question = '',
        wakeName = 'Buddy',
        language = 'Auto-detect',
      } = req.body as {
        transcript?: string;
        question?: string;
        wakeName?: string;
        language?: string;
      };

      if (!question.trim()) {
        res.status(400).json({error: 'A wake-name question is required.'});
        return;
      }

      const ai = getGeminiClient();
      const langRule =
        language && language !== 'Auto-detect'
          ? `Answer strictly in ${language}.`
          : 'Answer in the language of the question.';

      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: [
          'Meeting transcript so far:',
          transcript.trim() || '(No prior transcript lines yet.)',
          '',
          `Participant addressed "${wakeName}" with: ${question.trim()}`,
        ].join('\n'),
        system_instruction: [
          `You are ${wakeName} listening in Meeting Mode on a Google Meet or Zoom call.`,
          'Give a direct, spoken-ready reply in 1-3 short sentences grounded strictly in the transcript and general knowledge. Do not invent facts that contradict the transcript.',
          langRule,
        ].join(' '),
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
      });

      const answer = interaction.output_text?.trim();
      if (!answer) {
        res.status(502).json({error: 'Model returned an empty answer.'});
        return;
      }

      res.json({
        answer,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      const {status, message} = formatApiError(err);
      res.status(status).json({error: message});
    }
  });

  // Meeting Mode structured end-of-call summary (matches profile/chats/ export schema)
  app.post('/api/meeting/summarize', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    try {
      const {transcript = '', meetingTitle = 'Meeting Notes'} = req.body as {
        transcript?: string;
        meetingTitle?: string;
      };

      if (!transcript.trim()) {
        res.status(400).json({error: 'Transcript cannot be empty when generating a summary.'});
        return;
      }

      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: `Meeting title hint: ${meetingTitle}\n\nTranscript:\n${transcript.trim()}`,
        system_instruction:
          'Generate a crisp, structured post-call meeting summary with concrete action items, decisions, and open questions derived only from the transcript.',
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              title: {type: 'string'},
              executiveSummary: {type: 'string'},
              participants: {
                type: 'array',
                items: {type: 'string'},
              },
              keyDecisions: {
                type: 'array',
                items: {type: 'string'},
              },
              actionItems: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    owner: {type: 'string'},
                    task: {type: 'string'},
                    due: {type: 'string'},
                  },
                  required: ['owner', 'task', 'due'],
                },
              },
              openQuestions: {
                type: 'array',
                items: {type: 'string'},
              },
            },
            required: [
              'title',
              'executiveSummary',
              'participants',
              'keyDecisions',
              'actionItems',
              'openQuestions',
            ],
          },
        },
        store: false,
      });

      const rawJson = interaction.output_text?.trim();
      if (!rawJson) {
        res.status(502).json({error: 'Model returned an empty summary.'});
        return;
      }

      const summary = JSON.parse(rawJson);
      res.json({
        summary,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (err) {
      const {status, message} = formatApiError(err);
      res.status(status).json({error: message});
    }
  });

  // Alexa Bridge fast-path endpoint (mirrors POST /query with 5s budget inside Alexa's 8s timeout)
  app.post('/api/alexa/query', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const {
      query = '',
      wakeName = 'Buddy',
      requireAuthHeader = false,
      budgetMs = 5000,
    } = req.body as {
      query?: string;
      wakeName?: string;
      requireAuthHeader?: boolean;
      budgetMs?: number;
    };

    const trimmed = typeof query === 'string' ? query.trim() : '';
    if (!trimmed) {
      res.status(400).json({error: 'Query text is required for AMAZON.SearchQuery.'});
      return;
    }

    if (requireAuthHeader) {
      const auth = req.headers.authorization || '';
      if (!auth.startsWith('Basic ')) {
        res.setHeader('WWW-Authenticate', 'Basic realm="VibeBuddy Alexa Bridge"');
        res.status(401).json({
          error: 'Missing HTTP Basic Auth header. Configure RETRIEVAL_AUTH_USER and RETRIEVAL_AUTH_PASS.',
        });
        return;
      }
    }

    try {
      const ai = getGeminiClient();
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        input: trimmed,
        system_instruction: [
          `You are ${wakeName}'s Alexa fast-path endpoint (POST /query).`,
          'Answer in 1-2 crisp, direct spoken sentences under 45 words. No markdown, no bullet lists, no preamble.',
          'Stay strictly suitable for text-to-speech on an Echo device.',
        ].join(' '),
        generation_config: {
          thinking_level: 'minimal',
        },
        store: false,
      });

      const elapsedMs = Date.now() - startedAt;
      const speechText = interaction.output_text?.trim();
      if (!speechText) {
        res.status(502).json({error: 'Fast-path returned empty outputSpeech.'});
        return;
      }

      const safeBudget = Math.min(Math.max(Number(budgetMs) || 5000, 1500), 7500);
      const budgetStatus =
        elapsedMs <= safeBudget ? 'within_budget' : elapsedMs <= 8000 ? 'near_limit' : 'timeout_risk';

      const ssml = `<speak>${escapeXml(speechText)}</speak>`;
      res.json({
        outputSpeech: speechText,
        ssml,
        elapsedMs,
        budgetMs: safeBudget,
        alexaLimitMs: 8000,
        budgetStatus,
        alexaResponse: {
          version: '1.0',
          response: {
            outputSpeech: {
              type: 'SSML',
              ssml,
            },
            card: {
              type: 'Simple',
              title: wakeName,
              content: speechText,
            },
            shouldEndSession: false,
          },
        },
      });
    } catch (err) {
      const {status, message} = formatApiError(err);
      res.status(status).json({error: message});
    }
  });

  if (isProd) {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req: Request, res: Response) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build.');
      }
    });
  } else {
    const {createServer: createViteServer} = await import('vite');
    const vite = await createViteServer({
      server: {middlewareMode: true},
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`VibeBuddy server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
