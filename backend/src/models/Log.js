const mongoose = require('mongoose');

const LogSchema = new mongoose.Schema({
  userId: {
    type: Number,
    required: true,
  },
  action: {
    type: String,
    required: true, // e.g. 'CREATE_ATTEMPT', 'CREATE_SUCCESS', 'CREATE_FAILURE', 'FETCH_ACTIVE'
  },
  startDate: {
    type: Date,
  },
  endDate: {
    type: Date,
  },
  status: {
    type: String, // 'SUCCESS', 'FAILED'
    required: true,
  },
  reason: {
    type: String, // e.g. 'OVERLAP', 'CONCURRENCY_LOCK', 'SYSTEM_ERROR', 'NONE'
    default: null,
  },
  timestamp: {
    type: Date,
    default: Date.now,
  },
  details: {
    type: mongoose.Schema.Types.Mixed,
  },
});

module.exports = mongoose.model('Log', LogSchema);
