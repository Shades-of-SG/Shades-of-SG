const { Song, Instrument, TriviaQuestion, SongInstrument } = require('../models');
const { requestOpenAiJson } = require('./openaiJsonService');
const { isHeritageTheme, resolveVisualStyle } = require('../config/visualStyles');
const { isInstrumentalPlaceholderText } = require('../utils/sceneBlocks');

const SINGAPORE_CONTENT_REGEX = /\b(singapore|singapura|kampong|merlion|hdb|hawker|kopitiam|national day|ndp|majulah)\b/i;

function buildCurationContext(song) {
  const style = resolveVisualStyle(song.theme);
  const themeLabel = style.theme && style.theme !== 'Auto' ? style.theme : 'Music & Storytelling';
  const isInstrumental = isInstrumentalPlaceholderText(song.rawLyrics || song.lyrics);
  const combinedText = `${song.title || ''} ${isInstrumental ? '' : (song.rawLyrics || song.lyrics || '')}`;
  const isHeritage = isHeritageTheme(song.theme) || SINGAPORE_CONTENT_REGEX.test(combinedText);
  const instrumentalClause = isInstrumental
    ? ' This track is instrumental with no sung lyrics — focus strictly on musical arrangement, mood, rhythm, instrumentation, and soundscape, and do NOT fabricate lyrics.'
    : '';

  if (isHeritage) {
    return {
      isHeritage: true,
      isInstrumental,
      themeLabel,
      persona: 'cultural heritage, Singapore history, and music education expert',
      audience: 'Music learners, students, and Singapore culture enthusiasts.',
      articleRequirement:
        `It must cover the song's historical era, cultural significance, Singapore heritage context (e.g. independence era, National Day history, community traditions), and musical story.${instrumentalClause}`,
      summaryRequirement: "a concise 2-sentence summary of the song's heritage background",
      triviaBasis: 'historical or cultural facts mentioned in your aiSummary mini-article',
      instrumentRule:
        '"matchedInstrumentIds" MUST contain 1 to 4 instrument UUIDs chosen ONLY from the provided <available_instruments> list that best match the song\'s style/heritage.',
      descriptionExample:
        "An uplifting pop track celebrating Singapore urban life and vibrant night cityscapes.",
    };
  }

  return {
    isHeritage: false,
    isInstrumental,
    themeLabel,
    persona: 'music journalist, lyric analyst, and creative storytelling expert',
    audience: 'Music fans, rhythm game players, and curious listeners.',
    articleRequirement:
      `It must explore the song's genre, mood, ${isInstrumental ? 'sonic imagery, ' : 'lyrical imagery, '}artistic meaning, emotional journey, and soundscape. Do NOT fabricate Singapore historical or National Day claims when the song is not about Singapore history.${instrumentalClause}`,
    summaryRequirement: "a concise 2-sentence summary of the song's musical mood and thematic story",
    triviaBasis: 'musical, thematic, or lyrical facts mentioned in your aiSummary mini-article',
    instrumentRule:
      '"matchedInstrumentIds" MUST contain 1 to 4 instrument UUIDs chosen ONLY from the provided <available_instruments> list whose timbre or mood best complements this song (optional regional fusion pairing).',
    descriptionExample:
      'An atmospheric track blending vivid imagery and soaring melodies with emotional storytelling.',
  };
}

async function generateSongCurationDetails(songId) {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY is missing in process.env.');
  }

  const song = await Song.findByPk(songId);
  if (!song) {
    throw new Error(`Song with ID ${songId} not found.`);
  }

  const allInstruments = await Instrument.findAll();
  const availableInstrumentsInfo = allInstruments.map((inst) => ({
    id: inst.id,
    name: inst.name,
    origin: inst.origin || 'Singapore / Regional',
    description: inst.description || '',
  }));

  const context = buildCurationContext(song);

  const systemPrompt = `You are a ${context.persona}.
Your task is to analyze the provided song details and generate a rich educational mini-article, trivia questions based on that mini-article, and matching instruments.

<project_context>
Theme: ${context.themeLabel}
Target Audience: ${context.audience}
</project_context>

<available_instruments>
${JSON.stringify(availableInstrumentsInfo, null, 2)}
</available_instruments>

<output_format>
You must return ONLY a JSON object following this exact schema:
{
  "songDescription": "<string, a concise, engaging 1-2 sentence description of the song itself (e.g., '${context.descriptionExample}'). Do NOT include long background essays here, just a direct, short song description>",
  "aiSummary": "<string, a rich, engaging mini-article consisting of 3 to 4 detailed paragraphs separated by double line breaks (\\n\\n). ${context.articleRequirement}>",
  "culturalSummary": "<string, ${context.summaryRequirement}>",
  "trivia": [
    {
      "prompt": "<string, multiple choice trivia question strictly based on ${context.triviaBasis}>",
      "options": ["<string, Option A>", "<string, Option B>", "<string, Option C>", "<string, Option D>"],
      "correctAnswer": "<string, MUST be exactly identical to one of the 4 strings in options>"
    }
  ],
  "matchedInstrumentIds": ["<string, UUID of matched instrument from available_instruments list>"]
}

RULES:
1. "aiSummary" MUST be a detailed 3-4 paragraph mini-article. Separate paragraphs with double line breaks (\\n\\n).
2. "trivia" MUST contain exactly 5 multiple choice questions. Every question MUST be strictly factual and derived from the facts presented in your "aiSummary". Each MUST have 4 options and a correctAnswer matching one of the options.
3. ${context.instrumentRule}
4. "songDescription" MUST be a short 1-2 sentence musical and thematic description of the song itself.
5. Return ONLY valid JSON with no markdown formatting.
</output_format>`;

  const userMessage = `Song Title: ${song.title}
Artist: ${song.artist || 'Unknown'}
Theme: ${context.themeLabel}
Lyrics / Raw Lyrics:
${context.isInstrumental ? 'Instrumental track with no sung lyrics — focus on arrangement, mood, rhythm, and soundscape.' : (song.rawLyrics || 'No lyrics provided.')}`;

  const parsedData = await requestOpenAiJson({
    purpose: 'song curation details',
    system: systemPrompt,
    user: userMessage,
    temperature: 0.7,
    maxTokens: 4096,
  });

  const { songDescription, aiSummary, culturalSummary, trivia, matchedInstrumentIds } = parsedData;
  const finalArticle = (aiSummary || culturalSummary || '').trim();

  // 1. Update Song aiSummary and short description (if default or missing)
  const shortDesc = (songDescription || '').trim() || `An evocative musical piece celebrating ${song.title} with atmospheric melodies and cultural storytelling.`;
  const updates = {};
  if (finalArticle) updates.aiSummary = finalArticle;
  if (!song.description || song.description.trim() === '' || song.description === 'AI Generated') {
    updates.description = shortDesc;
  }
  if (Object.keys(updates).length > 0) {
    await song.update(updates);
  }

  // 2. Seed trivia questions
  if (Array.isArray(trivia) && trivia.length > 0) {
    await TriviaQuestion.destroy({ where: { songId } });
    const triviaRecords = trivia.map((t) => ({
      songId,
      prompt: t.prompt,
      type: 'MULTIPLE_CHOICE',
      options: Array.isArray(t.options) ? t.options : [],
      correctAnswer: t.correctAnswer,
    }));
    await TriviaQuestion.bulkCreate(triviaRecords);
  }

  // 3. Associate matched instruments
  if (Array.isArray(matchedInstrumentIds) && matchedInstrumentIds.length > 0) {
    const validInstrumentIds = matchedInstrumentIds.filter((id) =>
      allInstruments.some((inst) => inst.id === id)
    );
    await SongInstrument.destroy({ where: { songId } });
    if (validInstrumentIds.length > 0) {
      const songInstrumentRecords = validInstrumentIds.map((instrumentId) => ({
        songId,
        instrumentId,
      }));
      await SongInstrument.bulkCreate(songInstrumentRecords);
    }
  }

  return {
    aiSummary: finalArticle,
    triviaCount: trivia ? trivia.length : 0,
    matchedInstrumentIds: matchedInstrumentIds || [],
  };
}

async function generateSongArticle(songId) {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is missing in process.env.');

  const song = await Song.findByPk(songId);
  if (!song) throw new Error(`Song with ID ${songId} not found.`);

  const allInstruments = await Instrument.findAll();
  const availableInstrumentsInfo = allInstruments.map((inst) => ({
    id: inst.id,
    name: inst.name,
    origin: inst.origin || 'Singapore / Regional',
    description: inst.description || '',
  }));

  const context = buildCurationContext(song);

  const systemPrompt = `You are a ${context.persona}.
Your task is to analyze the provided song details and generate a rich mini-article and matching instruments.

<project_context>
Theme: ${context.themeLabel}
Target Audience: ${context.audience}
</project_context>

<available_instruments>
${JSON.stringify(availableInstrumentsInfo, null, 2)}
</available_instruments>

<output_format>
You must return ONLY a JSON object following this exact schema:
{
  "aiSummary": "<string, a rich, engaging mini-article consisting of 3 to 4 detailed paragraphs separated by double line breaks (\\n\\n). ${context.articleRequirement}>",
  "matchedInstrumentIds": ["<string, UUID of matched instrument from available_instruments list>"]
}

RULES:
1. "aiSummary" MUST be a detailed 3-4 paragraph mini-article. Separate paragraphs with double line breaks (\\n\\n).
2. ${context.instrumentRule}
3. Return ONLY valid JSON with no markdown formatting.
</output_format>`;

  const userMessage = `Song Title: ${song.title}
Artist: ${song.artist || 'Unknown'}
Theme: ${context.themeLabel}
Lyrics / Raw Lyrics:
${context.isInstrumental ? 'Instrumental track with no sung lyrics — focus on arrangement, mood, rhythm, and soundscape.' : (song.rawLyrics || 'No lyrics provided.')}`;

  const parsedData = await requestOpenAiJson({
    purpose: 'song educational article',
    system: systemPrompt,
    user: userMessage,
    temperature: 0.7,
    maxTokens: 2048,
  });

  const { aiSummary, matchedInstrumentIds } = parsedData;
  const finalArticle = (aiSummary || '').trim();

  if (finalArticle) {
    await song.update({ aiSummary: finalArticle });
  }

  if (Array.isArray(matchedInstrumentIds) && matchedInstrumentIds.length > 0) {
    const validInstrumentIds = matchedInstrumentIds.filter((id) =>
      allInstruments.some((inst) => inst.id === id)
    );
    await SongInstrument.destroy({ where: { songId } });
    if (validInstrumentIds.length > 0) {
      const songInstrumentRecords = validInstrumentIds.map((instrumentId) => ({
        songId,
        instrumentId,
      }));
      await SongInstrument.bulkCreate(songInstrumentRecords);
    }
  }

  return {
    aiSummary: finalArticle,
    matchedInstrumentIds: matchedInstrumentIds || [],
  };
}

async function generateSongTrivia(songId) {
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is missing in process.env.');

  const song = await Song.findByPk(songId);
  if (!song) throw new Error(`Song with ID ${songId} not found.`);

  const context = buildCurationContext(song);

  const systemPrompt = `You are a ${context.persona}.
Your task is to generate interactive trivia questions strictly based on the provided mini-article about the song.

<project_context>
Theme: ${context.themeLabel}
</project_context>

<output_format>
You must return ONLY a JSON object following this exact schema:
{
  "trivia": [
    {
      "prompt": "<string, multiple choice trivia question strictly based on facts mentioned in the provided article>",
      "options": ["<string, Option A>", "<string, Option B>", "<string, Option C>", "<string, Option D>"],
      "correctAnswer": "<string, MUST be exactly identical to one of the 4 strings in options>"
    }
  ]
}

RULES:
1. "trivia" MUST contain exactly 5 multiple choice questions.
2. Every question MUST be strictly factual and derived from the facts presented in the provided "Article" below.
3. Each MUST have 4 options and a correctAnswer matching one of the options.
4. Return ONLY valid JSON with no markdown formatting.
</output_format>`;

  const userMessage = `Song Title: ${song.title}
Artist: ${song.artist || 'Unknown'}
Theme: ${context.themeLabel}
Article:
${song.aiSummary || song.description || 'No article provided.'}`;

  const parsedData = await requestOpenAiJson({
    purpose: 'song trivia generation',
    system: systemPrompt,
    user: userMessage,
    temperature: 0.7,
    maxTokens: 2048,
  });

  const { trivia } = parsedData;

  if (Array.isArray(trivia) && trivia.length > 0) {
    await TriviaQuestion.destroy({ where: { songId } });
    const triviaRecords = trivia.map((t) => ({
      songId,
      prompt: t.prompt,
      type: 'MULTIPLE_CHOICE',
      options: Array.isArray(t.options) ? t.options : [],
      correctAnswer: t.correctAnswer,
    }));
    await TriviaQuestion.bulkCreate(triviaRecords);
  }

  return {
    triviaCount: trivia ? trivia.length : 0,
    trivia: trivia || []
  };
}

module.exports = { generateSongCurationDetails, generateSongArticle, generateSongTrivia };
