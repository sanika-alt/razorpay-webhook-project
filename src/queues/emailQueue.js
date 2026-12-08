const { Queue } = require('bullmq');
const IORedis = require('ioredis');

// Producer connection fails fast when Redis is down, so webhook.js gets an
// error immediately and answers 500 (Razorpay then retries) instead of
// hanging until Razorpay's own timeout. Do NOT reuse this connection in the
// worker: workers need maxRetriesPerRequest: null and must keep waiting.
const connection = new IORedis(process.env.REDIS_URL, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 1,
});

const emailQueue = new Queue('emailQueue', {
  connection,
  defaultJobOptions: {
    attempts: 7, // 1 initial try + 6 retries
    // BullMQ exponential delay is 2^(attempt-1) * delay: 1s, 2s, 4s, 8s, 16s, 32s
    backoff: { type: 'exponential', delay: 1000 },
    // Keep completed jobs for a day: bounds Redis memory and keeps the
    // jobId dedup window open. The unique index on Order covers older duplicates.
    removeOnComplete: { age: 24 * 3600 },
    // Keep failed jobs so exhausted ones can be inspected and replayed.
    removeOnFail: false,
  },
});

module.exports = emailQueue;