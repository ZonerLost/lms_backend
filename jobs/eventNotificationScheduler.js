const cron = require('node-cron');
const Event = require('../models/Event');
const User = require('../models/User');
const { createEventStartingSoonNotification } = require('../utils/overviewNotificationService');

/**
 * Calculate event start datetime from eventDate and startTime
 */
const calculateEventStartTime = (eventDate, startTime) => {
  if (!eventDate || !startTime) return null;

  try {
    // Parse eventDate (should be a Date object or ISO string)
    const date = new Date(eventDate);
    if (isNaN(date.getTime())) return null;

    // Parse startTime (format: "HH:MM" or "HH:MM:SS")
    const timeParts = startTime.split(':');
    if (timeParts.length < 2) return null;

    const hours = parseInt(timeParts[0], 10);
    const minutes = parseInt(timeParts[1], 10);

    if (isNaN(hours) || isNaN(minutes)) return null;

    // Set time on the date
    const eventStart = new Date(date);
    eventStart.setHours(hours, minutes, 0, 0);

    return eventStart;
  } catch (error) {
    console.error('Error calculating event start time:', error);
    return null;
  }
};

/**
 * Find admin for event creator
 */
const findAdminForEvent = async (createdBy) => {
  try {
    const creator = await User.findById(createdBy).select('role createdBy');
    if (!creator) return null;

    // If event was created by admin directly
    if (creator.role === 'admin') {
      return creator._id;
    }

    // If event was created by instructor, find the admin
    if (creator.role === 'instructor' && creator.createdBy) {
      const admin = await User.findById(creator.createdBy).select('role');
      if (admin && admin.role === 'admin') {
        return admin._id;
      }
    }

    return null;
  } catch (error) {
    console.error('Error finding admin for event:', error);
    return null;
  }
};

/**
 * Cron job to check for events starting in 15 minutes
 * Runs every minute
 */
const eventNotificationScheduler = cron.schedule('* * * * *', async () => {
  try {
    const now = new Date();
    const fifteenMinutesFromNow = new Date(now.getTime() + 15 * 60 * 1000);

    // Find all upcoming events
    const upcomingEvents = await Event.find({
      status: 'Upcoming',
    })
      .select('title eventDate startTime meetingLink createdBy')
      .lean();

    for (const event of upcomingEvents) {
      try {
        // Calculate event start time
        const eventStartTime = calculateEventStartTime(event.eventDate, event.startTime);
        if (!eventStartTime) continue;

        // Check if event starts between 14-15 minutes from now (narrow window to prevent duplicates)
        // This ensures notification is created only once when event is exactly 15 minutes away
        const fourteenMinutesFromNow = new Date(now.getTime() + 14 * 60 * 1000);
        if (eventStartTime >= fourteenMinutesFromNow && eventStartTime <= fifteenMinutesFromNow) {
          // Find admin for this event
          const adminId = await findAdminForEvent(event.createdBy);
          if (!adminId) continue;

          // Create notification (function handles duplicate prevention)
          await createEventStartingSoonNotification(adminId, event._id);
        }
      } catch (error) {
        console.error(`Error processing event ${event._id}:`, error);
        // Continue with next event
      }
    }
  } catch (error) {
    console.error('Error in event notification scheduler:', error);
  }
});

module.exports = { eventNotificationScheduler };

