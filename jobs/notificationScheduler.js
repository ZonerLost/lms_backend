const cron = require('node-cron');
const SuperAdminNotification = require('../models/SuperAdminNotification');
const User = require('../models/User');
const nodemailer = require('nodemailer');

// Create email transporter
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

/**
 * Send notification email to recipients
 */
const sendNotificationEmail = async (notification, recipients) => {
  const emailResults = {
    sent: [],
    failed: [],
  };

  // Prepare attachments array for nodemailer
  const emailAttachments = [];
  if (notification.attachments && notification.attachments.length > 0) {
    for (const attachment of notification.attachments) {
      try {
        // Fetch the file from Cloudinary URL
        const response = await fetch(attachment.url);
        if (!response.ok) {
          console.error(`Failed to fetch attachment ${attachment.fileName} from ${attachment.url}`);
          continue;
        }
        
        // Get the file buffer
        const buffer = Buffer.from(await response.arrayBuffer());
        
        // Add to attachments array with original filename
        emailAttachments.push({
          filename: attachment.fileName,
          content: buffer,
          contentType: attachment.mimeType || undefined,
        });
      } catch (error) {
        console.error(`Error processing attachment ${attachment.fileName}:`, error);
        // Continue with other attachments even if one fails
      }
    }
  }

  for (const recipient of recipients) {
    try {
      const mailOptions = {
        from: `"${notification.from}" <${process.env.EMAIL_USER}>`,
        to: recipient.email,
        subject: notification.title,
        html: `
          <!DOCTYPE html>
          <html>
          <head>
            <style>
              body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
              .container { max-width: 600px; margin: 0 auto; padding: 20px; }
              .header { background-color: #1890ff; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
              .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
              .priority-high { border-left: 4px solid #ff4d4f; }
              .priority-medium { border-left: 4px solid #faad14; }
              .priority-low { border-left: 4px solid #52c41a; }
              .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
              .logo-container { text-align: center; margin-bottom: 20px; }
              .logo-container img { max-width: 150px; max-height: 150px; object-fit: contain; }
            </style>
          </head>
          <body>
            <div class="container">
              <div class="header">
                <h1>${notification.title}</h1>
              </div>
              <div class="content priority-${notification.priority}">
                ${notification.logo && notification.logo.url ? `
                  <div class="logo-container">
                    <img src="${notification.logo.url}" alt="Notification Logo" />
                  </div>
                ` : ''}
                <p><strong>From:</strong> ${notification.from}</p>
                <p><strong>Type:</strong> ${notification.notificationType}</p>
                <p><strong>Priority:</strong> ${notification.priority.toUpperCase()}</p>
                <hr>
                <p>${notification.description}</p>
                <div style="white-space: pre-wrap; margin-top: 20px;">${notification.content}</div>
                ${notification.attachments && notification.attachments.length > 0 ? `
                  <div style="margin-top: 20px;">
                    <h3>Attachments (${notification.attachments.length}):</h3>
                    <p>Please see the attached files below with their original names.</p>
                    <ul>
                      ${notification.attachments.map(att => `<li>${att.fileName}</li>`).join('')}
                    </ul>
                  </div>
                ` : ''}
                <p style="margin-top: 30px;">Best regards,<br>${notification.from}</p>
              </div>
              <div class="footer">
                <p>This is an automated notification from LMS. Please do not reply to this message.</p>
              </div>
            </div>
          </body>
          </html>
        `,
        attachments: emailAttachments,
      };

      const info = await transporter.sendMail(mailOptions);
      emailResults.sent.push(recipient.email);
      console.log(`Notification email sent to ${recipient.email}:`, info.messageId);
    } catch (error) {
      console.error(`Error sending email to ${recipient.email}:`, error);
      emailResults.failed.push({
        email: recipient.email,
        error: error.message,
      });
    }
  }

  return emailResults;
};

/**
 * Cron job to process scheduled notifications
 * Runs every minute to check for notifications that need to be sent
 */
const notificationScheduler = cron.schedule('* * * * *', async () => {
  console.log('Running notification scheduler...');

  try {
    const now = new Date();

    // Find all scheduled notifications where scheduledFor <= current time
    const scheduledNotifications = await SuperAdminNotification.find({
      status: 'scheduled',
      scheduledFor: { $lte: now },
    })
      .populate('recipientIds', 'email')
      .populate('createdBy', 'firstName lastName email');

    console.log(`Found ${scheduledNotifications.length} scheduled notifications to process`);

    for (const notification of scheduledNotifications) {
      try {
        // Get recipient emails
        let recipientEmails = [];
        
        if (notification.recipients && notification.recipients.includes('All Admins')) {
          // Get all active admin emails
          const allAdmins = await User.find({ role: 'admin', isActive: true }).select('email');
          recipientEmails = allAdmins.map(admin => ({ email: admin.email }));
        } else if (notification.recipientIds && notification.recipientIds.length > 0) {
          // Get emails from populated recipientIds
          recipientEmails = notification.recipientIds
            .filter(recipient => recipient && recipient.email)
            .map(recipient => ({ email: recipient.email }));
        }

        // Update notification status to 'sent' and set sentAt
        notification.status = 'sent';
        notification.sentAt = now;
        notification.scheduledFor = null; // Clear scheduled date since it's now sent

        // Send emails if delivery method includes email
        if ((notification.deliveryMethod === 'email' || notification.deliveryMethod === 'both') && recipientEmails.length > 0) {
          try {
            const emailResults = await sendNotificationEmail(notification, recipientEmails);
            
            notification.emailSent = emailResults.sent.length > 0;
            notification.emailSentTo = emailResults.sent;
            notification.emailFailed = emailResults.failed;
          } catch (emailError) {
            console.error(`Error sending notification emails for notification ${notification._id}:`, emailError);
            // Don't fail the notification if email fails, just mark it
            notification.emailSent = false;
            notification.emailFailed = recipientEmails.map(r => ({
              email: r.email,
              error: emailError.message,
            }));
          }
        }

        // Save the updated notification
        await notification.save();
        console.log(`Notification ${notification._id} has been sent successfully`);

      } catch (error) {
        console.error(`Error processing scheduled notification ${notification._id}:`, error);
        // Mark as failed if there's an error
        try {
          notification.status = 'failed';
          await notification.save();
        } catch (saveError) {
          console.error(`Error saving failed status for notification ${notification._id}:`, saveError);
        }
      }
    }

    console.log('Notification scheduler completed');
  } catch (error) {
    console.error('Error in notification scheduler:', error);
  }
}, {
  scheduled: false, // Don't start automatically, will be started manually
  timezone: "America/New_York" // Adjust to your timezone
});

/**
 * Manual check function that can be called directly
 */
const checkScheduledNotifications = async () => {
  const now = new Date();

  try {
    const scheduledNotifications = await SuperAdminNotification.find({
      status: 'scheduled',
      scheduledFor: { $lte: now },
    })
      .populate('recipientIds', 'email')
      .populate('createdBy', 'firstName lastName email');

    console.log(`Found ${scheduledNotifications.length} scheduled notifications to process`);

    for (const notification of scheduledNotifications) {
      try {
        let recipientEmails = [];
        
        if (notification.recipients && notification.recipients.includes('All Admins')) {
          const allAdmins = await User.find({ role: 'admin', isActive: true }).select('email');
          recipientEmails = allAdmins.map(admin => ({ email: admin.email }));
        } else if (notification.recipientIds && notification.recipientIds.length > 0) {
          recipientEmails = notification.recipientIds
            .filter(recipient => recipient && recipient.email)
            .map(recipient => ({ email: recipient.email }));
        }

        notification.status = 'sent';
        notification.sentAt = now;
        notification.scheduledFor = null; // Clear scheduled date since it's now sent

        if ((notification.deliveryMethod === 'email' || notification.deliveryMethod === 'both') && recipientEmails.length > 0) {
          try {
            const emailResults = await sendNotificationEmail(notification, recipientEmails);
            notification.emailSent = emailResults.sent.length > 0;
            notification.emailSentTo = emailResults.sent;
            notification.emailFailed = emailResults.failed;
          } catch (emailError) {
            console.error(`Error sending notification emails:`, emailError);
            notification.emailSent = false;
            notification.emailFailed = recipientEmails.map(r => ({
              email: r.email,
              error: emailError.message,
            }));
          }
        }

        await notification.save();
        console.log(`Notification ${notification._id} has been sent successfully`);

      } catch (error) {
        console.error(`Error processing scheduled notification ${notification._id}:`, error);
        try {
          notification.status = 'failed';
          await notification.save();
        } catch (saveError) {
          console.error(`Error saving failed status:`, saveError);
        }
      }
    }
  } catch (error) {
    console.error('Error in manual notification check:', error);
  }
};

module.exports = {
  notificationScheduler,
  checkScheduledNotifications,
};

