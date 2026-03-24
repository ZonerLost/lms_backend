const mongoose = require('mongoose');

const conferenceSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Conference name is required'],
    trim: true,
  },
  time: {
    type: String,
    trim: true,
  },
  image: {
    type: String, // URL from Cloudinary
  },
  conferenceLink: {
    type: String,
    trim: true,
  },
  participants: [{
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
  }],
  createdBy: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: [true, 'Creator is required'],
  },
  status: {
    type: String,
    enum: ['Upcoming', 'Ongoing', 'Completed', 'Cancelled'],
    default: 'Upcoming',
  },
}, {
  timestamps: true,
});

module.exports = mongoose.model('Conference', conferenceSchema);

