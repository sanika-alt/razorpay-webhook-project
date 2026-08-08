require('dotenv').config();

const express = require('express');
const mongoose = require('mongoose');
const webhookRouter = require('./routes/webhook');

const app = express();

// mongoose.connect() doesn't need to be awaited before app.listen() --
// Mongoose buffers queries internally until the connection is ready.
mongoose
  .connect(process.env.MONGO_URI)
  .then(() => console.log('MongoDB connected successfully'))
  .catch((error) => console.error('MongoDB connection error:', error.message));

// Mounted before any global body parser -- webhook.js needs the raw
// request body for signature verification, so if express.json() is
// ever added later, it must come after this line, not before.
app.use('/webhook', webhookRouter);

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});