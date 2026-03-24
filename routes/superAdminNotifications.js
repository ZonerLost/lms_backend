const express = require('express');
const multer = require('multer');
const router = express.Router();
const SuperAdminNotification = require('../models/SuperAdminNotification');
const User = require('../models/User');
const { protect } = require('../middleware/auth');
const { uploadFileToCloudinary, getResourceType } = require('../utils/uploadFileToCloudinary');
const nodemailer = require('nodemailer');

// Configure multer for file uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 50 * 1024 * 1024, // 50MB limit
  },
  fileFilter: (req, file, cb) => {
    // Allow images, videos, and documents
    if (
      file.mimetype.startsWith('image/') ||
      file.mimetype.startsWith('video/') ||
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'application/msword' ||
      file.mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      file.mimetype.startsWith('application/')
    ) {
      cb(null, true);
    } else {
      cb(new Error('File type not allowed'), false);
    }
  },
});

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
          filename: attachment.fileName, // Use original filename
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
        attachments: emailAttachments, // Attach files with original names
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

// @route   GET /api/super-admin-notifications/admins
// @desc    Get all admins for recipient selection
// @access  Private (Super Admin only)
router.get('/admins', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Super admin access required.',
      });
    }

    const admins = await User.find({ 
      role: 'admin',
      isActive: true 
    }).select('_id firstName lastName email').sort({ firstName: 1, lastName: 1 });

    res.status(200).json({
      success: true,
      data: admins,
    });
  } catch (error) {
    console.error('Error fetching admins:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   POST /api/super-admin-notifications
// @desc    Create a new super admin notification
// @access  Private (Super Admin only)
router.post('/', protect, upload.fields([
  { name: 'logo', maxCount: 1 },
  { name: 'attachments', maxCount: 10 }
]), async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Super admin access required.',
      });
    }

    const {
      title,
      description,
      content,
      from,
      recipients,
      notificationType,
      deliveryMethod,
      priority,
      scheduleType,
      scheduledDate,
    } = req.body;

    // Validation
    if (!title || !description || !content || !from || !recipients || !deliveryMethod) {
      return res.status(400).json({
        success: false,
        message: 'Please provide all required fields',
      });
    }

    // Parse recipients (can be "All Admins" or array of admin IDs)
    let recipientIds = [];
    let recipientEmails = [];
    let allAdminsSelected = false;

    if (typeof recipients === 'string') {
      const parsedRecipients = JSON.parse(recipients);
      if (Array.isArray(parsedRecipients)) {
        if (parsedRecipients.includes('All Admins')) {
          allAdminsSelected = true;
          const allAdmins = await User.find({ role: 'admin', isActive: true }).select('_id email');
          recipientIds = allAdmins.map(admin => admin._id);
          recipientEmails = allAdmins.map(admin => admin.email);
        } else {
          // Individual admin IDs
          recipientIds = parsedRecipients.filter(id => id !== 'All Admins');
          const admins = await User.find({ 
            _id: { $in: recipientIds },
            role: 'admin',
            isActive: true 
          }).select('_id email');
          recipientEmails = admins.map(admin => admin.email);
        }
      }
    }

    // Determine senderType based on "from" field
    const getSenderType = (fromValue) => {
      const lowerFrom = fromValue?.toLowerCase() || '';
      if (lowerFrom.includes('system') || lowerFrom.includes('administrator')) return 'System';
      if (lowerFrom.includes('marketing')) return 'Marketing';
      if (lowerFrom.includes('security')) return 'Security';
      return 'Admin';
    };

    // Handle logo upload to Cloudinary
    let logoData = null;
    if (req.files && req.files.logo && req.files.logo.length > 0) {
      try {
        const logoFile = req.files.logo[0];
        const resourceType = getResourceType(logoFile.mimetype);
        
        // Only allow images for logo
        if (resourceType !== 'image') {
          return res.status(400).json({
            success: false,
            message: 'Logo must be an image file',
          });
        }

        const folder = `lms-notifications/${req.user._id}/logo`;
        const result = await uploadFileToCloudinary(
          logoFile.buffer,
          folder,
          'image',
          false // No thumbnail needed for logo
        );

        logoData = {
          url: result.secure_url,
          publicId: result.public_id,
        };
      } catch (uploadError) {
        console.error('Error uploading logo to Cloudinary:', uploadError);
        return res.status(500).json({
          success: false,
          message: 'Failed to upload logo',
          error: uploadError.message,
        });
      }
    }

    // Handle attachments upload to Cloudinary
    const attachments = [];
    if (req.files && req.files.attachments && req.files.attachments.length > 0) {
      for (const file of req.files.attachments) {
        try {
          const resourceType = getResourceType(file.mimetype);
          const folder = `lms-notifications/${req.user._id}/attachments`;

          const result = await uploadFileToCloudinary(
            file.buffer,
            folder,
            resourceType,
            resourceType === 'image' || resourceType === 'video'
          );

          let thumbnailUrl = null;
          if ((resourceType === 'image' || resourceType === 'video') && result.eager && result.eager.length > 0) {
            thumbnailUrl = result.eager[0].secure_url;
          }

          attachments.push({
            type: resourceType,
            url: result.secure_url,
            thumbnail: thumbnailUrl,
            publicId: result.public_id,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype,
          });
        } catch (uploadError) {
          console.error('Error uploading attachment to Cloudinary:', uploadError);
          // Continue with other files even if one fails
        }
      }
    }

    // Determine status and scheduled date
    const isScheduled = scheduleType === 'later' && scheduledDate;
    const status = isScheduled ? 'scheduled' : 'sent';
    let scheduledFor = null;
    if (isScheduled && scheduledDate) {
      try {
        scheduledFor = new Date(scheduledDate);
        if (isNaN(scheduledFor.getTime())) {
          console.error('Invalid scheduled date:', scheduledDate);
          scheduledFor = null;
        }
      } catch (error) {
        console.error('Error parsing scheduled date:', error);
        scheduledFor = null;
      }
    }
    const sentAt = !isScheduled ? new Date() : null;

    // Create notification
    const notification = new SuperAdminNotification({
      title,
      description,
      content,
      from,
      senderType: getSenderType(from),
      recipients: allAdminsSelected ? ['All Admins'] : recipientIds.map(id => id.toString()),
      recipientIds,
      notificationType: notificationType || 'announcement',
      deliveryMethod,
      priority: priority || 'medium',
      status,
      scheduledFor,
      sentAt,
      logo: logoData,
      attachments,
      createdBy: req.user._id,
    });

    await notification.save();

    // Send emails if delivery method includes email and not scheduled
    if (!isScheduled && (deliveryMethod === 'email' || deliveryMethod === 'both') && recipientEmails.length > 0) {
      try {
        const emailResults = await sendNotificationEmail(notification, recipientEmails.map(email => ({ email })));
        
        notification.emailSent = emailResults.sent.length > 0;
        notification.emailSentTo = emailResults.sent;
        notification.emailFailed = emailResults.failed;
        await notification.save();
      } catch (emailError) {
        console.error('Error sending notification emails:', emailError);
        notification.status = 'failed';
        await notification.save();
      }
    }

    res.status(201).json({
      success: true,
      message: isScheduled ? 'Notification scheduled successfully' : 'Notification sent successfully',
      data: notification,
    });
  } catch (error) {
    console.error('Error creating notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/super-admin-notifications/received
// @desc    Get notifications received by admin
// @access  Private (Admin only)
router.get('/received', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Admin access required.',
      });
    }

    const now = new Date();

    // Find notifications where the current admin is a recipient
    // Check both recipientIds array and "All Admins" in recipients array
    // For scheduled notifications, only include those where scheduledFor <= current time
    const notifications = await SuperAdminNotification.find({
      $and: [
        {
          $or: [
            { recipientIds: req.user._id },
            { recipients: 'All Admins' }
          ]
        },
        {
          $or: [
            { status: 'sent' }, // Always show sent notifications
            { 
              status: 'scheduled',
              scheduledFor: { $lte: now } // Only show scheduled notifications that have reached their scheduled time
            }
          ]
        }
      ]
    })
      .populate('recipientIds', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email')
      .populate('readBy.userId', 'firstName lastName email')
      .sort({ createdAt: -1 });

    // Transform notifications to include read status for current user
    const userIdStr = req.user._id.toString();
    const transformedNotifications = notifications.map(notification => {
      const isRead = notification.readBy.some(
        readEntry => {
          if (!readEntry.userId) return false;
          // Handle both populated (object) and unpopulated (ObjectId) userId
          const entryUserId = readEntry.userId._id ? readEntry.userId._id.toString() : readEntry.userId.toString();
          return entryUserId === userIdStr;
        }
      );
      const readEntry = notification.readBy.find(
        readEntry => {
          if (!readEntry.userId) return false;
          // Handle both populated (object) and unpopulated (ObjectId) userId
          const entryUserId = readEntry.userId._id ? readEntry.userId._id.toString() : readEntry.userId.toString();
          return entryUserId === userIdStr;
        }
      );
      
      return {
        ...notification.toObject(),
        isRead: isRead,
        readAt: readEntry ? readEntry.readAt : null,
      };
    });

    res.status(200).json({
      success: true,
      data: transformedNotifications,
    });
  } catch (error) {
    console.error('Error fetching received notifications:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/super-admin-notifications/:id/read
// @desc    Mark notification as read by admin (toggles read/unread status)
// @access  Private (Admin only)
router.put('/:id/read', protect, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Admin access required.',
      });
    }

    const { id } = req.params;
    const { markAsRead } = req.body; // Optional: true to mark as read, false to mark as unread, undefined to toggle

    // Find notification where the current admin is a recipient
    const notification = await SuperAdminNotification.findOne({
      _id: id,
      $or: [
        { recipientIds: req.user._id },
        { recipients: 'All Admins' }
      ]
    });

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found or you are not a recipient',
      });
    }

    // Check if admin already marked as read
    const userIdStr = req.user._id.toString();
    const readEntryIndex = notification.readBy.findIndex(
      readEntry => {
        if (!readEntry.userId) return false;
        // Handle both populated (object) and unpopulated (ObjectId) userId
        const entryUserId = readEntry.userId._id ? readEntry.userId._id.toString() : readEntry.userId.toString();
        return entryUserId === userIdStr;
      }
    );
    const alreadyRead = readEntryIndex !== -1;

    // Determine action: if markAsRead is explicitly provided, use it; otherwise toggle
    const shouldMarkAsRead = markAsRead !== undefined ? markAsRead : !alreadyRead;

    if (shouldMarkAsRead && !alreadyRead) {
      // Add admin to readBy array
      notification.readBy.push({
        userId: req.user._id,
        readAt: new Date(),
      });
      await notification.save();
    } else if (!shouldMarkAsRead && alreadyRead) {
      // Remove admin from readBy array
      notification.readBy.splice(readEntryIndex, 1);
      await notification.save();
    }

    // Populate the notification before returning
    await notification.populate('readBy.userId', 'firstName lastName email');

    // Calculate current read status for this user
    const isCurrentlyRead = notification.readBy.some(
      readEntry => {
        if (!readEntry.userId) return false;
        // Handle both populated (object) and unpopulated (ObjectId) userId
        const entryUserId = readEntry.userId._id ? readEntry.userId._id.toString() : readEntry.userId.toString();
        return entryUserId === userIdStr;
      }
    );

    res.status(200).json({
      success: true,
      message: isCurrentlyRead ? 'Notification marked as read' : 'Notification marked as unread',
      data: {
        ...notification.toObject(),
        isRead: isCurrentlyRead,
      },
    });
  } catch (error) {
    console.error('Error marking notification as read:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/super-admin-notifications
// @desc    Get all super admin notifications
// @access  Private (Super Admin only)
router.get('/', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Super admin access required.',
      });
    }

    const notifications = await SuperAdminNotification.find({ createdBy: req.user._id })
      .populate('recipientIds', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: notifications,
    });
  } catch (error) {
    console.error('Error fetching notifications:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   GET /api/super-admin-notifications/:id
// @desc    Get a single notification by ID
// @access  Private (Super Admin only)
router.get('/:id', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Super admin access required.',
      });
    }

    const notification = await SuperAdminNotification.findById(req.params.id)
      .populate('recipientIds', 'firstName lastName email')
      .populate('createdBy', 'firstName lastName email');

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    res.status(200).json({
      success: true,
      data: notification,
    });
  } catch (error) {
    console.error('Error fetching notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   PUT /api/super-admin-notifications/:id
// @desc    Update a notification
// @access  Private (Super Admin only)
router.put('/:id', protect, upload.fields([
  { name: 'logo', maxCount: 1 },
  { name: 'attachments', maxCount: 10 }
]), async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Super admin access required.',
      });
    }

    const notification = await SuperAdminNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    if (notification.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to update this notification',
      });
    }

    const {
      title,
      description,
      content,
      from,
      recipients,
      notificationType,
      deliveryMethod,
      priority,
      scheduleType,
      scheduledDate,
    } = req.body;

    // Update fields
    if (title !== undefined) notification.title = title;
    if (description !== undefined) notification.description = description;
    if (content !== undefined) notification.content = content;
    if (from) {
      notification.from = from;
      const getSenderType = (fromValue) => {
        const lowerFrom = fromValue?.toLowerCase() || '';
        if (lowerFrom.includes('system') || lowerFrom.includes('administrator')) return 'System';
        if (lowerFrom.includes('marketing')) return 'Marketing';
        if (lowerFrom.includes('security')) return 'Security';
        return 'Admin';
      };
      notification.senderType = getSenderType(from);
    }
    if (notificationType) notification.notificationType = notificationType;
    if (deliveryMethod) notification.deliveryMethod = deliveryMethod;
    if (priority) notification.priority = priority;

    // Handle recipients update
    if (recipients) {
      let recipientIds = [];
      let allAdminsSelected = false;

      if (typeof recipients === 'string') {
        const parsedRecipients = JSON.parse(recipients);
        if (Array.isArray(parsedRecipients)) {
          if (parsedRecipients.includes('All Admins')) {
            allAdminsSelected = true;
            const allAdmins = await User.find({ role: 'admin', isActive: true }).select('_id');
            recipientIds = allAdmins.map(admin => admin._id);
          } else {
            recipientIds = parsedRecipients.filter(id => id !== 'All Admins');
          }
        }
      }

      notification.recipients = allAdminsSelected ? ['All Admins'] : recipientIds.map(id => id.toString());
      notification.recipientIds = recipientIds;
    }

    // Handle scheduling
    if (scheduleType === 'later' && scheduledDate) {
      notification.status = 'scheduled';
      notification.scheduledFor = new Date(scheduledDate);
    } else if (scheduleType === 'now') {
      notification.status = 'sent';
      notification.scheduledFor = null;
      notification.sentAt = new Date();
    }

    // Handle logo upload
    if (req.files && req.files.logo && req.files.logo.length > 0) {
      try {
        const logoFile = req.files.logo[0];
        const resourceType = getResourceType(logoFile.mimetype);
        
        // Only allow images for logo
        if (resourceType !== 'image') {
          return res.status(400).json({
            success: false,
            message: 'Logo must be an image file',
          });
        }

        // Delete old logo from Cloudinary if it exists
        if (notification.logo && notification.logo.publicId) {
          try {
            const cloudinary = require('cloudinary').v2;
            await cloudinary.uploader.destroy(notification.logo.publicId);
          } catch (deleteError) {
            console.error('Error deleting old logo from Cloudinary:', deleteError);
            // Continue even if deletion fails
          }
        }

        const folder = `lms-notifications/${req.user._id}/logo`;
        const result = await uploadFileToCloudinary(
          logoFile.buffer,
          folder,
          'image',
          false // No thumbnail needed for logo
        );

        notification.logo = {
          url: result.secure_url,
          publicId: result.public_id,
        };
      } catch (uploadError) {
        console.error('Error uploading logo to Cloudinary:', uploadError);
        return res.status(500).json({
          success: false,
          message: 'Failed to upload logo',
          error: uploadError.message,
        });
      }
    }

    // Handle new attachments
    if (req.files && req.files.attachments && req.files.attachments.length > 0) {
      for (const file of req.files.attachments) {
        try {
          const resourceType = getResourceType(file.mimetype);
          const folder = `lms-notifications/${req.user._id}/attachments`;

          const result = await uploadFileToCloudinary(
            file.buffer,
            folder,
            resourceType,
            resourceType === 'image' || resourceType === 'video'
          );

          let thumbnailUrl = null;
          if ((resourceType === 'image' || resourceType === 'video') && result.eager && result.eager.length > 0) {
            thumbnailUrl = result.eager[0].secure_url;
          }

          notification.attachments.push({
            type: resourceType,
            url: result.secure_url,
            thumbnail: thumbnailUrl,
            publicId: result.public_id,
            fileName: file.originalname,
            fileSize: file.size,
            mimeType: file.mimetype,
          });
        } catch (uploadError) {
          console.error('Error uploading attachment:', uploadError);
        }
      }
    }

    await notification.save();

    res.status(200).json({
      success: true,
      message: 'Notification updated successfully',
      data: notification,
    });
  } catch (error) {
    console.error('Error updating notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

// @route   DELETE /api/super-admin-notifications/:id
// @desc    Delete a notification
// @access  Private (Super Admin only)
router.delete('/:id', protect, async (req, res) => {
  try {
    if (req.user.role !== 'superadmin') {
      return res.status(403).json({
        success: false,
        message: 'Not authorized. Super admin access required.',
      });
    }

    const notification = await SuperAdminNotification.findById(req.params.id);

    if (!notification) {
      return res.status(404).json({
        success: false,
        message: 'Notification not found',
      });
    }

    if (notification.createdBy.toString() !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'Not authorized to delete this notification',
      });
    }

    // TODO: Delete attachments from Cloudinary if needed

    await notification.deleteOne();

    res.status(200).json({
      success: true,
      message: 'Notification deleted successfully',
    });
  } catch (error) {
    console.error('Error deleting notification:', error);
    res.status(500).json({
      success: false,
      message: 'Server error',
      error: error.message,
    });
  }
});

module.exports = router;
