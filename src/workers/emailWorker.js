// Runs as its own process (npm run worker), separate from server.js --
// so it needs its own require('dotenv').config() call.
require('dotenv').config();

const { Worker } = require('bullmq');
const IORedis = require('ioredis');

const connection = new IORedis(process.env.REDIS_URL, {
  maxRetriesPerRequest: null, // required by BullMQ for internal retry handling
});

// 'emailQueue' must match the queue name used in emailQueue.js --
// this is how the worker knows which Redis queue to consume from.
const emailWorker = new Worker(
  'emailQueue',
      async (job) => {
    // Simulated send -- in production this would call a real email
    // service (SendGrid, Nodemailer, etc.) using job.data.
    console.log('Sending email for order...', job.data);
  },
  { connection }
);

emailWorker.on('completed', (job) => {
  console.log(`Job ${job.id} completed successfully`);
});

emailWorker.on('failed', (job, err) => {
  console.error(`Job ${job.id} failed:`, err.message);
});

console.log('Email worker is listening for jobs...');