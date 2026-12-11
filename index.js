require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const { tokenGenerate } = require('@vonage/jwt');
const { Vonage } = require('@vonage/server-sdk');

const app = express();
const port = process.env.PORT || 3000;

app.set('trust proxy', true);
app.use(express.static(path.join(__dirname, 'pages')));
app.use(express.static('static'));
app.use(express.json());

// Express 5 leaves req.body undefined when no body is sent
app.use((req, res, next) => {
  req.body ??= {};
  next();
});

app.use(cors());

// --- Vonage Setup ---
const appId = process.env.VONAGE_APPLICATION_ID;
const vonageNumber = (process.env.VONAGE_PHONE_NUMBER || '').replace(/^\+/, '');
let privateKey;

if (process.env.VONAGE_PRIVATE_KEY) {
  try {
    privateKey = fs.readFileSync(process.env.VONAGE_PRIVATE_KEY, 'utf8');
  } catch {
    // Entered as an inline string with escaped newlines
    privateKey = process.env.VONAGE_PRIVATE_KEY.replace(/\\n/g, '\n');
  }
} else if (process.env.VONAGE_PRIVATE_KEY64) {
  privateKey = Buffer.from(process.env.VONAGE_PRIVATE_KEY64, 'base64').toString('utf8');
}

if (!appId || !privateKey) {
  console.error('Missing VONAGE_APPLICATION_ID and/or VONAGE_PRIVATE_KEY.');
  process.exit(1);
}

const vonage = new Vonage({ applicationId: appId, privateKey });

// --- Hotline Configuration ---
const VOICES = {
  operator: process.env.OPERATOR_VOICE || 'en-US-Chirp3-HD-Sulafat',
  santa: process.env.SANTA_VOICE || 'en-US-Chirp3-HD-Algenib',
};

const DEBUG_TRANSCRIPTS = process.env.DEBUG_TRANSCRIPTS === 'true';

// --- Helpers ---
function getBaseUrl(req) {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/$/, '');
  }
  if (process.env.CODESPACE_NAME) {
    const domain =
      process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || 'app.github.dev';
    return `https://${process.env.CODESPACE_NAME}-${port}.${domain}`;
  }
  return `https://${req.get('host')}`;
}

function sanitizeNumber(num = '') {
  return String(num).replace(/[^\d]/g, '');
}

function googleTalk(text, voiceName, extra = {}) {
  return {
    action: 'talk',
    text,
    provider: 'google',
    providerOptions: {
      name: voiceName,
      language_code: 'en-US',
    },
    ...extra,
  };
}

function getHoldMusicActions(baseUrl) {
  // Set HOLD_MUSIC_URL=none in .env to skip audio streaming while testing
  if (process.env.HOLD_MUSIC_URL === 'none') return [];

  const streamUrl = process.env.HOLD_MUSIC_URL || `${baseUrl}/christmas-hold.mp3`;
  return [
    {
      action: 'stream',
      streamUrl: [streamUrl],
      loop: 1,
      bargeIn: false,
    },
  ];
}

function buildOptInNcco(baseUrl, callerNumber, retry = 0) {
  const prompt =
    retry === 0
      ? "Welcome to the North Pole! Parents, before we connect you to Santa, press or say 1 if you'd like us to text this number your child's Christmas wishlist. Or press or say 2 to skip the text."
      : "Sorry, I didn't catch that. Press or say 1 to receive a text message of your child's wishlist, or press or say 2 to skip the text.";

  return [
    googleTalk(prompt, VOICES.operator, { bargeIn: true }),
    {
      action: 'input',
      type: ['dtmf', 'speech'],
      dtmf: {
        maxDigits: 1,
        timeOut: 6,
      },
      speech: {
        language: 'en-US',
        context: ['1', 'one', 'yes', '2', 'two', 'no', 'skip'],
        startTimeout: 6,
        endOnSilence: 2,
        maxDuration: 5,
      },
      eventUrl: [
        `${baseUrl}/voice/opt-in?from=${encodeURIComponent(callerNumber)}&retry=${retry}`,
      ],
    },
  ];
}

function buildSantaHandoffNcco(baseUrl, { confirmationText, sendSms, callerNumber }) {
  const wishlistUrl =
    `${baseUrl}/voice/wishlist?sms=${sendSms ? '1' : '0'}` +
    `&to=${encodeURIComponent(callerNumber || '')}&retry=0`;

  return [
    googleTalk(confirmationText, VOICES.operator),
    ...getHoldMusicActions(baseUrl),
    googleTalk(
      "Ho, ho, ho! Merry Christmas! This is Santa Claus up at the North Pole. The elves and I are getting the sleigh ready... and I'd love to hear from you! What would you like for Christmas this year?",
      VOICES.santa
    ),
    {
      action: 'input',
      type: ['speech'],
      speech: {
        language: 'en-US',
        startTimeout: 10,
        endOnSilence: 3,
        maxDuration: 45,
      },
      eventUrl: [wishlistUrl],
    },
  ];
}

function parseOptInChoice(body = {}) {
  const digits = body.dtmf?.digits?.trim();
  if (digits === '1') return true;
  if (digits === '2') return false;

  const spoken = body.speech?.results?.[0]?.text?.toLowerCase() || '';
  if (/\b(1|one|yes|yeah|yep|sure|text)\b/.test(spoken)) return true;
  if (/\b(2|two|no|nope|skip|don't)\b/.test(spoken)) return false;

  return null;
}

async function sendWishlistSms(toNumber, transcript) {
  const cleanTo = sanitizeNumber(toNumber);
  if (!cleanTo || !vonageNumber) return;

  try {
    const { messageUUID } = await vonage.messages.send({
      messageType: 'text',
      channel: 'sms',
      to: cleanTo,
      from: vonageNumber,
      text: `North Pole Hotline - Here is what your child asked Santa for:\n\n"${transcript}"\n\nHappy Holidays!`,
    });
    console.log(`Wishlist SMS queued (UUID: ${messageUUID})`);
  } catch (error) {
    console.error('Failed to send wishlist SMS:', error.response?.data || error.message);
  }
}

// --- Web Client Routes ---
app.get('/', (req, res) => {
  res.sendFile(path.resolve(__dirname, 'pages/index.html'));
});

async function createUser(displayName) {
  const username = displayName.toLowerCase().replaceAll(' ', '-');
  try {
    await vonage.users.createUser({
      name: username,
      displayName,
    });
  } catch {
    // User already exists
  }
  return username;
}

app.get('/token', async (req, res) => {
  const displayName = req.query.name;
  if (!displayName) {
    return res.status(400).json({ error: 'Name query parameter is required' });
  }

  const username = await createUser(displayName);
  const aclPaths = {
    paths: {
      '/*/rtc/**': {},
      '/*/sessions/**': {},
      '/*/conversations/**': {},
      '/*/knocking/**': {},
      '/*/legs/**': {},
    },
  };

  const token = tokenGenerate(appId, privateKey, {
    exp: Math.round(Date.now() / 1000) + 86400,
    sub: username,
    acl: aclPaths,
  });

  res.json({ token });
});

// --- Voice Webhooks ---
app.get('/voice/answer', (req, res) => {
  const baseUrl = getBaseUrl(req);
  const callerNumber = sanitizeNumber(req.query.from || req.query.phone);

  // PSTN call (or Web Client call that passed a parent phone number)
  if (callerNumber) {
    return res.json(buildOptInNcco(baseUrl, callerNumber, 0));
  }

  // Web Client call without a phone number -> skip SMS opt-in, go straight to Santa
  return res.json(
    buildSantaHandoffNcco(baseUrl, {
      confirmationText:
        'Welcome to the North Pole! Hand the device to your child while we connect you to Santa.',
      sendSms: false,
      callerNumber: '',
    })
  );
});

app.post('/voice/opt-in', (req, res) => {
  const baseUrl = getBaseUrl(req);
  const callerNumber = sanitizeNumber(req.query.from || req.body.from);
  const retry = Number(req.query.retry || 0);
  const choice = parseOptInChoice(req.body);

  // Unrecognized or timeout: retry once, then default safely to no SMS
  if (choice === null && retry < 1) {
    return res.json(buildOptInNcco(baseUrl, callerNumber, retry + 1));
  }

  const sendSms = choice === true;
  const confirmationText = sendSms
    ? "Got it! We'll text the wishlist to this number after the call. Hand the phone to your child while we connect you to Santa."
    : "No problem, we won't send a text. Hand the phone to your child while we connect you to Santa.";

  return res.json(
    buildSantaHandoffNcco(baseUrl, {
      confirmationText,
      sendSms,
      callerNumber,
    })
  );
});

app.post('/voice/wishlist', (req, res) => {
  const baseUrl = getBaseUrl(req);
  const sendSms = req.query.sms === '1';
  const callerNumber = sanitizeNumber(req.query.to);
  const retry = Number(req.query.retry || 0);

  const transcript = req.body.speech?.results?.[0]?.text?.trim();

  if (!transcript) {
    if (retry < 1) {
      return res.json([
        googleTalk(
          "Oh, the North Pole wind must be blowing hard today... I didn't quite hear you! Go ahead and tell Santa again, what would you like for Christmas?",
          VOICES.santa
        ),
        {
          action: 'input',
          type: ['speech'],
          speech: {
            language: 'en-US',
            startTimeout: 10,
            endOnSilence: 3,
            maxDuration: 45,
          },
          eventUrl: [
            `${baseUrl}/voice/wishlist?sms=${sendSms ? '1' : '0'}&to=${encodeURIComponent(callerNumber)}&retry=${retry + 1}`,
          ],
        },
      ]);
    }

    // Second miss: warm sign-off, no empty SMS
    return res.json([
      googleTalk(
        "Ho, ho, ho! It sounds a little snowy on the line today, so I'll check my list twice for you anyway. Be good, and Merry Christmas!",
        VOICES.santa
      ),
    ]);
  }

  if (DEBUG_TRANSCRIPTS) {
    console.log('DEBUG wishlist transcript:', transcript);
  }

  // Send SMS asynchronously so Santa replies with zero delay
  if (sendSms && callerNumber) {
    sendWishlistSms(callerNumber, transcript);
  }

  return res.json([
    googleTalk(
      "Ho, ho, ho! That sounds wonderful! I'm writing that down for the elves right now. Make sure you get to bed early on Christmas Eve... Merry Christmas!",
      VOICES.santa
    ),
  ]);
});

app.all('/voice/event', (req, res) => {
  console.log('VOICE EVENT:', req.body.status || req.body);
  res.sendStatus(200);
});

// --- Messages & RTC Webhooks ---
app.post('/messages/inbound', (req, res) => {
  console.log('INBOUND MESSAGE:', req.body.message_uuid || req.body);
  res.sendStatus(200);
});

app.post('/messages/status', (req, res) => {
  console.log('MESSAGE STATUS:', req.body.status, req.body.message_uuid);
  res.sendStatus(200);
});

app.post('/webhooks/rtcevent', (req, res) => {
  console.log('RTC EVENT:', req.body.type || req.body);
  res.sendStatus(200);
});

app.listen(port, () => {
  console.log(`Call Santa hotline listening at http://localhost:${port}`);
});