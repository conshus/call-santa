require('dotenv').config();

const fs = require('fs');
const path = require('path');
const { Vonage } = require('@vonage/server-sdk');

let vonage;

const PORT = process.env.PORT || '3000';
const DOMAIN =
  process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || 'app.github.dev';
const PUBLIC_URL = process.env.CODESPACE_NAME
  ? `https://${process.env.CODESPACE_NAME}-${PORT}.${DOMAIN}`
  : (process.env.PUBLIC_URL || '').replace(/\/$/, '');

console.log('setup.js running...');

if (process.env.VONAGE_API_KEY && process.env.VONAGE_API_SECRET) {
  console.log('Environment variables already set. Skipping setup.');
  process.exit(0);
}

if (!PUBLIC_URL) {
  console.error(
    'Could not determine PUBLIC_URL. Run this inside a GitHub Codespace or set PUBLIC_URL in your environment first.'
  );
  process.exit(1);
}

let step = 'SET_API_KEY';
console.log('Vonage setup utility for GitHub Codespaces -- press "q" to exit');
console.log(
  'This utility will need your Vonage API key, API secret and signature secret. They will be saved to your .env file,'
);
console.log(
  'where they will be visible only to you and collaborators on this project.'
);
console.log(
  'Find your API key and secret at: https://dashboard.vonage.com/getting-started-guide'
);
console.log(
  'Find your signature secret under "Signed webhooks" at: https://dashboard.vonage.com/settings'
);
console.log('PUBLIC_URL:', PUBLIC_URL);
console.log('Enter your API Key:');

process.stdin.on('data', (data) => {
  const value = data.toString().trim();

  if (value === 'q') {
    return process.exit(0);
  }

  switch (step) {
    case 'SET_API_KEY':
      return setApiKey(value);
    case 'SET_API_SECRET':
      return setApiSecret(value);
    case 'SET_SIGNATURE_SECRET':
      return setSignatureSecret(value);
    case 'SET_APP_NAME':
      return setAppName(value);
    case 'BUY_NUMBER':
      return buyNumberQuestion(value);
    case 'SET_COUNTRY_CODE':
      return setCountryCode(value);
    default:
      return;
  }
});

function setApiKey(value) {
  if (!value) {
    console.log('(Cannot be blank.) Enter your API key:');
    return;
  }
  process.env.VONAGE_API_KEY = value;
  step = 'SET_API_SECRET';
  console.log('Enter your API secret:');
}

function setApiSecret(value) {
  if (!value) {
    console.log('(Cannot be blank.) Enter your API secret:');
    return;
  }
  process.env.VONAGE_API_SECRET = value;
  step = 'SET_SIGNATURE_SECRET';
  console.log('Enter your signature secret:');
}

function setSignatureSecret(value) {
  if (!value) {
    console.log('(Cannot be blank.) Enter your signature secret:');
    return;
  }
  process.env.VONAGE_SIGNATURE_SECRET = value;
  step = 'SET_APP_NAME';
  console.log('Enter a name for your Application:');
}

function setAppName(value) {
  if (!value) {
    console.log('(Cannot be blank.) Enter a name for your Application:');
    return;
  }
  createApp(value);
}

function buyNumberQuestion(value) {
  const answer = value.toLowerCase();
  if (answer === 'y') {
    step = 'SET_COUNTRY_CODE';
    console.log('Set the country code for your number (ex. US or GB):');
  } else if (answer === 'n') {
    writeEnv();
  } else {
    console.log('Please enter Y or N. Want to buy a number? (Y/N):');
  }
}

function setCountryCode(value) {
  if (!value) {
    console.log(
      '(Cannot be blank.) Set the country code for your number (ex. US or GB):'
    );
    return;
  }
  buyPhoneNumber(value);
}

async function buyPhoneNumber(rawCountryCode) {
  const countryCode = rawCountryCode.toUpperCase();
  process.env.COUNTRY_CODE = countryCode;

  console.log('Searching for a number in country:', countryCode);
  try {
    const results = await vonage.numbers.getAvailableNumbers({
      country: countryCode,
      features: ['VOICE', 'SMS'],
    });

    const numbers = results.numbers || [];
    if (numbers.length === 0) {
      console.log(
        'No VOICE+SMS numbers found in this country. Enter another country code (or press "q" to quit):'
      );
      return;
    }

    const chosen = numbers[0];
    console.log('Found a number:', chosen.msisdn);

    await vonage.numbers.buyNumber({
      country: chosen.country,
      msisdn: chosen.msisdn,
    });
    console.log('Bought the number!');
    await updatePhoneNumber(chosen);
  } catch (error) {
    console.error('Error searching/buying number:', error);
    process.exit(1);
  }
}

async function updatePhoneNumber(number) {
  console.log('Linking phone number to application...');
  const resp = await vonage.numbers.updateNumber({
    country: process.env.COUNTRY_CODE,
    msisdn: number.msisdn,
    appId: process.env.VONAGE_APPLICATION_ID,
  });

  if (resp.errorCode !== '200') {
    console.error(`Error linking number: ${resp.errorCodeLabel}`);
    process.exit(1);
  }

  console.log('Linked number to application!');
  process.env.VONAGE_PHONE_NUMBER = number.msisdn;
  writeEnv();
}

async function createApp(appName) {
  console.log('Creating your Application...');
  vonage = new Vonage(
    {
      apiKey: process.env.VONAGE_API_KEY,
      apiSecret: process.env.VONAGE_API_SECRET,
    },
    { debug: false }
  );

  try {
    const app = await vonage.applications.createApplication({
      name: appName,
      capabilities: {
        voice: {
          webhooks: {
            answer_url: {
              address: `${PUBLIC_URL}/voice/answer`,
              http_method: 'GET',
            },
            event_url: {
              address: `${PUBLIC_URL}/voice/event`,
              http_method: 'POST',
            },
          },
          signed_callbacks: true,
        },
        messages: {
          version: 'v1',
          webhooks: {
            inbound_url: {
              address: `${PUBLIC_URL}/messages/inbound`,
              http_method: 'POST',
            },
            status_url: {
              address: `${PUBLIC_URL}/messages/status`,
              http_method: 'POST',
            },
          },
        },
        rtc: {
          webhooks: {
            event_url: {
              address: `${PUBLIC_URL}/webhooks/rtcevent`,
              http_method: 'POST',
            },
          },
          signed_callbacks: true,
        },
      },
    });

    console.log('Application created with ID:', app.id);
    process.env.VONAGE_APPLICATION_ID = app.id;
    process.env.VONAGE_APPLICATION_NAME = appName;

    const keyPath = path.join(__dirname, 'private.key');
    fs.writeFileSync(keyPath, app.keys.private_key, 'utf8');
    console.log('Private key saved to private.key');

    process.env.VONAGE_PRIVATE_KEY64 = Buffer.from(
      app.keys.private_key,
      'utf8'
    ).toString('base64');

    step = 'BUY_NUMBER';
    console.log('Want to buy a number? (Y/N):');
  } catch (error) {
    console.error('Error creating Application:', error);
    process.exit(1);
  }
}

function writeEnv() {
  const contents = [
    `PUBLIC_URL="${PUBLIC_URL}"`,
    `VONAGE_API_KEY="${process.env.VONAGE_API_KEY || ''}"`,
    `VONAGE_API_SECRET="${process.env.VONAGE_API_SECRET || ''}"`,
    `VONAGE_SIGNATURE_SECRET="${process.env.VONAGE_SIGNATURE_SECRET || ''}"`,
    `VONAGE_APPLICATION_NAME="${process.env.VONAGE_APPLICATION_NAME || ''}"`,
    `VONAGE_APPLICATION_ID="${process.env.VONAGE_APPLICATION_ID || ''}"`,
    `COUNTRY_CODE="${process.env.COUNTRY_CODE || ''}"`,
    `VONAGE_PHONE_NUMBER="${process.env.VONAGE_PHONE_NUMBER || ''}"`,
    `VONAGE_PRIVATE_KEY="./private.key"`,
    `VONAGE_PRIVATE_KEY64="${process.env.VONAGE_PRIVATE_KEY64 || ''}"`,
    `# SANTA_VOICE="en-US-Chirp3-HD-Algenib"`,
    `# OPERATOR_VOICE="en-US-Chirp3-HD-Sulafat"`,
    `# HOLD_MUSIC_URL="none"`,
    `# DEBUG_TRANSCRIPTS="false"`,
    '',
  ].join('\n');

  fs.writeFileSync(path.join(__dirname, '.env'), contents, 'utf8');
  console.log('Environment variables saved to .env');
  console.log(
    `Reminder: Make sure port ${PORT} is set to "Public" in the Codespaces Ports tab so Vonage webhooks can reach ${PUBLIC_URL}`
  );
  process.exit(0);
}