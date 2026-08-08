const { Queue } = require('bullmq');
const IORedis = require('ioredis');

const connection = new IORedis(process.env.REDIS_URL, {
  maxRetriesPerRequest: null, // required by BullMQ for internal retry handling
});

// 'emailQueue' is the queue name -- emailWorker.js must reference this
// exact same name to consume jobs added here.
const emailQueue = new Queue('emailQueue', { connection });

module.exports = emailQueue;