const nodemailer = require('nodemailer');
const dns = require('dns').promises;

// Create reusable transporter object using SMTP transport
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

// Verify transporter configuration
transporter.verify((error, success) => {
  if (error) {
    console.error('Email transporter error:', error);
  } else {
    console.log('Email server is ready to send messages');
  }
});
 
/**
 * Send invitation email to new student/instructor
 * @param {Object} options - Email options
 * @param {String} options.email - Recipient email
 * @param {String} options.firstName - First name
 * @param {String} options.lastName - Last name
 * @param {String} options.studentId - Student ID (for students)
 * @param {String} options.employeeId - Employee ID (for instructors)
 * @param {String} options.invitationLink - Invitation link
 */
const sendInvitationEmail = async ({ email, firstName, lastName, studentId, employeeId, invitationLink }) => {
  try {
    const mailOptions = {
      from: `"LMS System" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'Welcome to LMS - Account Invitation',
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background-color: #1890ff; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
            .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
            .button { display: inline-block; padding: 12px 30px; background-color: #1890ff; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
            .credentials { background-color: #fff; padding: 15px; border-left: 4px solid #1890ff; margin: 20px 0; }
            .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Welcome to LMS!</h1>
            </div>
            <div class="content">
              <p>Dear ${firstName} ${lastName},</p>
              <p>You have been invited to join our Learning Management System. Your account has been created successfully.</p>
              
              <div class="credentials">
                <h3>Your Account Information:</h3>
                ${studentId ? `<p><strong>Student ID:</strong> ${studentId}</p>` : ''}
                ${employeeId ? `<p><strong>Employee ID:</strong> ${employeeId}</p>` : ''}
                <p><strong>Email:</strong> ${email}</p>
              </div>
              
              <p>Click the button below to accept the invitation and automatically log in to your account:</p>
              <a href="${invitationLink}" class="button">Accept Invitation & Login</a>
              
              <p>Or copy and paste this link into your browser:</p>
              <p style="word-break: break-all; color: #1890ff;">${invitationLink}</p>
              
              <p><strong>Note:</strong> You will be automatically logged in when you click the link. Please change your password after your first login for security purposes.</p>
              
              <p>Best regards,<br>LMS Administration Team</p>
            </div>
            <div class="footer">
              <p>This is an automated email. Please do not reply to this message.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Invitation email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending invitation email:', error);
    throw error;
  }
};

/**
 * Send welcome email with login instructions
 * @param {Object} options - Email options
 * @param {String} options.email - Recipient email
 * @param {String} options.firstName - First name
 * @param {String} options.lastName - Last name
 * @param {String} options.studentId - Student ID (for students)
 * @param {String} options.employeeId - Employee ID (for instructors)
 * @param {String} options.loginUrl - Login page URL
 */
const sendWelcomeEmail = async ({ email, firstName, lastName, studentId, employeeId, loginUrl }) => {
  try {
    const mailOptions = {
      from: `"LMS System" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'Welcome to LMS - Login Instructions',
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background-color: #52c41a; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
            .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
            .button { display: inline-block; padding: 12px 30px; background-color: #52c41a; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
            .credentials { background-color: #fff; padding: 15px; border-left: 4px solid #52c41a; margin: 20px 0; }
            .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
            .instructions { background-color: #e6f7ff; padding: 15px; border-radius: 5px; margin: 20px 0; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Welcome to LMS!</h1>
            </div>
            <div class="content">
              <p>Dear ${firstName} ${lastName},</p>
              <p>Welcome to our Learning Management System! Your account has been successfully created.</p>
              
              <div class="credentials">
                <h3>Your Account Information:</h3>
                ${studentId ? `<p><strong>Student ID:</strong> ${studentId}</p>` : ''}
                ${employeeId ? `<p><strong>Employee ID:</strong> ${employeeId}</p>` : ''}
                <p><strong>Email:</strong> ${email}</p>
              </div>
              
              <p>Click the button below to go to the login page:</p>
              <a href="${loginUrl}" class="button">Go to Login Page</a>
              
              <p>Or copy and paste this link into your browser:</p>
              <p style="word-break: break-all; color: #52c41a;">${loginUrl}</p>
              
              <div class="instructions">
                <h3>How to Login:</h3>
                <ol>
                  <li>Go to the LMS login page</li>
                  <li>Enter your email address${studentId ? ' or Student ID' : ''}${employeeId ? ' or Employee ID' : ''}</li>
                  <li>Enter your password</li>
                  <li>Click "Sign In"</li>
                </ol>
              </div>
              
              <p><strong>Note:</strong> Please change your password after your first login for security purposes.</p>
              
              <p><strong>Important Security Tips:</strong></p>
              <ul>
                <li>Change your password after your first login</li>
                <li>Never share your login credentials with anyone</li>
                <li>If you suspect unauthorized access, contact support immediately</li>
              </ul>
              
              <p>We're excited to have you on board!</p>
              
              <p>Best regards,<br>LMS Administration Team</p>
            </div>
            <div class="footer">
              <p>This is an automated email. Please do not reply to this message.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Welcome email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending welcome email:', error);
    throw error;
  }
};

/**
 * Send password reset email with reset link
 * @param {Object} options
 * @param {String} options.email
 * @param {String} options.firstName
 * @param {String} options.lastName
 * @param {String} options.resetUrl
 */
const sendPasswordResetEmail = async ({ email, firstName, lastName, resetUrl }) => {
  try {
    const mailOptions = {
      from: `"LMS System" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'LMS - Password Reset Request',
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background-color: #faad14; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
            .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
            .button { display: inline-block; padding: 12px 30px; background-color: #faad14; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
            .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Password Reset</h1>
            </div>
            <div class="content">
              <p>Dear ${firstName || ''} ${lastName || ''},</p>
              <p>We received a request to reset the password for your LMS account.</p>
              <p>If you made this request, please click the button below to set a new password:</p>
              <a href="${resetUrl}" class="button">Reset Password</a>
              <p>Or copy and paste this link into your browser:</p>
              <p style="word-break: break-all; color: #faad14;">${resetUrl}</p>
              <p><strong>If you did not request a password reset, you can safely ignore this email.</strong></p>
              <p>This reset link will expire in 1 hour.</p>
              <p>Best regards,<br>LMS Administration Team</p>
            </div>
            <div class="footer">
              <p>This is an automated email. Please do not reply to this message.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Password reset email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending password reset email:', error);
    throw error;
  }
};

/**
 * Send notification email
 * @param {Object} options
 * @param {String} options.email - Recipient email
 * @param {String} options.title - Notification title
 * @param {String} options.description - Notification description
 * @param {String} options.content - Notification content
 * @param {String} options.from - Sender name
 * @param {String} options.notificationType - Type (announcement/alert)
 * @param {String} options.priority - Priority (low/medium/high)
 * @param {Array} options.attachments - Array of attachment objects with url and fileName
 */
const sendNotificationEmail = async ({ 
  email, 
  title, 
  description, 
  content, 
  from, 
  notificationType, 
  priority,
  attachments = []
}) => {
  try {
    const mailOptions = {
      from: `"${from}" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: title,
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
            .attachment-list { margin-top: 20px; }
            .attachment-item { padding: 8px; background: white; margin: 5px 0; border-radius: 4px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>${title}</h1>
            </div>
            <div class="content priority-${priority}">
              <p><strong>From:</strong> ${from}</p>
              <p><strong>Type:</strong> ${notificationType}</p>
              <p><strong>Priority:</strong> ${priority.toUpperCase()}</p>
              <hr>
              <p>${description}</p>
              <div style="white-space: pre-wrap; margin-top: 20px;">${content}</div>
              ${attachments && attachments.length > 0 ? `
                <div class="attachment-list">
                  <h3>Attachments:</h3>
                  ${attachments.map(att => `
                    <div class="attachment-item">
                      <a href="${att.url}" target="_blank" style="color: #1890ff; text-decoration: none;">
                        ${att.fileName}
                      </a>
                    </div>
                  `).join('')}
                </div>
              ` : ''}
              <p style="margin-top: 30px;">Best regards,<br>${from}</p>
            </div>
            <div class="footer">
              <p>This is an automated notification from LMS. Please do not reply to this message.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`Notification email sent to ${email}:`, info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error(`Error sending notification email to ${email}:`, error);
    throw error;
  }
};

/**
 * Send payment reminder email
 * @param {Object} options
 * @param {String} options.email
 * @param {String} options.firstName
 * @param {String} options.lastName
 * @param {String} options.planName
 * @param {Number} options.amount
 * @param {Date|String} options.billingDate
 * @param {Number} options.daysLeft
 */
const sendPaymentReminderEmail = async ({
  email,
  firstName = '',
  lastName = '',
  planName,
  amount,
  billingDate,
  daysLeft,
}) => {
  try {
    const billingDateValue = new Date(billingDate);
    const billingDateLabel = Number.isNaN(billingDateValue.getTime())
      ? ''
      : billingDateValue.toLocaleDateString();
    const amountLabel = typeof amount === 'number' ? amount.toFixed(2) : '0.00';
    const whenLabel = daysLeft === 0
      ? 'today'
      : `in ${daysLeft} day${daysLeft > 1 ? 's' : ''}`;

    const mailOptions = {
      from: `"LMS Billing" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: `Payment Reminder - ${planName}`,
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background-color: #1890ff; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
            .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
            .summary { background-color: #fff; padding: 15px; border-left: 4px solid #1890ff; margin: 20px 0; }
            .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Payment Reminder</h1>
            </div>
            <div class="content">
              <p>Dear ${firstName} ${lastName},</p>
              <p>This is a reminder that your subscription payment is due ${whenLabel}.</p>
              <div class="summary">
                <p><strong>Plan:</strong> ${planName}</p>
                <p><strong>Amount:</strong> $${amountLabel}</p>
                <p><strong>Billing Date:</strong> ${billingDateLabel || '-'}</p>
              </div>
              <p>Thank you,<br/>LMS Billing Team</p>
            </div>
            <div class="footer">
              <p>This is an automated billing reminder email from LMS.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Payment reminder email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending payment reminder email:', error);
    throw error;
  }
};

/**
 * Send temporary password email (admin-initiated reset)
 * @param {Object} options
 * @param {String} options.email - Recipient email
 * @param {String} options.firstName - First name
 * @param {String} options.lastName - Last name
 * @param {String} options.temporaryPassword - Temporary password
 * @param {String} options.loginUrl - Login page URL
 */
const sendTemporaryPasswordEmail = async ({ email, firstName, lastName, temporaryPassword, loginUrl }) => {
  try {
    const mailOptions = {
      from: `"LMS System" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'LMS - Your Password Has Been Reset',
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background-color: #ff4d4f; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
            .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
            .button { display: inline-block; padding: 12px 30px; background-color: #ff4d4f; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
            .password-box { background-color: #fff; padding: 20px; border: 2px dashed #ff4d4f; border-radius: 5px; margin: 20px 0; text-align: center; }
            .password { font-size: 24px; font-weight: bold; color: #ff4d4f; letter-spacing: 2px; font-family: monospace; }
            .warning { background-color: #fff7e6; border-left: 4px solid #faad14; padding: 15px; margin: 20px 0; }
            .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
            .instructions { background-color: #e6f7ff; padding: 15px; border-radius: 5px; margin: 20px 0; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>Password Reset</h1>
            </div>
            <div class="content">
              <p>Dear ${firstName} ${lastName},</p>
              <p>Your account password has been reset by an administrator. Below is your new temporary password:</p>

              <div class="password-box">
                <p style="margin: 0; color: #666; font-size: 14px;">Temporary Password</p>
                <p class="password">${temporaryPassword}</p>
              </div>

              <div class="warning">
                <p><strong>⚠ Important:</strong> This is a temporary password. You must change it after logging in for security purposes.</p>
              </div>

              <p>Click the button below to log in to your account:</p>
              <a href="${loginUrl}" class="button">Login to LMS</a>

              <p>Or copy and paste this link into your browser:</p>
              <p style="word-break: break-all; color: #ff4d4f;">${loginUrl}</p>

              <div class="instructions">
                <h3>Steps to Access Your Account:</h3>
                <ol>
                  <li>Click the login button above or go to the login page</li>
                  <li>Enter your email address</li>
                  <li>Copy and paste the temporary password shown above</li>
                  <li>Click "Sign In"</li>
                  <li><strong>Immediately change your password</strong> to a secure password of your choice</li>
                </ol>
              </div>

              <p><strong>Security Recommendations:</strong></p>
              <ul>
                <li>Change your password immediately after logging in</li>
                <li>Create a strong password with at least 8 characters</li>
                <li>Use a combination of letters, numbers, and special characters</li>
                <li>Do not share your password with anyone</li>
                <li>If you did not request this reset, contact support immediately</li>
              </ul>

              <p>If you have any questions or concerns, please contact our support team.</p>

              <p>Best regards,<br>LMS Administration Team</p>
            </div>
            <div class="footer">
              <p>This is an automated email. Please do not reply to this message.</p>
              <p>If you did not request this password reset, please contact support immediately.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Temporary password email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending temporary password email:', error);
    throw error;
  }
};

/**
 * Validate email format and domain
 * @param {String} email - Email address to validate
 * @returns {Object} - { valid: boolean, error: string }
 */
const validateEmail = async (email) => {
  // Basic email format validation
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return { valid: false, error: 'Invalid email format' };
  }

  // Extract domain and local part
  const parts = email.split('@');
  const localPart = parts[0];
  const domain = parts[1];
  
  if (!domain) {
    return { valid: false, error: 'Invalid email domain' };
  }

  // Check for common dummy/invalid domains
  const invalidDomains = ['example.com', 'test.com', 'dummy.com', 'invalid.com', 'fake.com', 'test123.com', 'dummy123.com'];
  if (invalidDomains.includes(domain.toLowerCase())) {
    return { valid: false, error: 'Invalid email domain' };
  }

  // Check for common fake email patterns in local part
  const fakePatterns = ['test', 'dummy', 'fake', 'invalid', 'temp', 'temporary', 'sample'];
  const localLower = localPart.toLowerCase();
  if (fakePatterns.some(pattern => localLower.includes(pattern) && localPart.length < 8)) {
    return { valid: false, error: 'Email appears to be a test/dummy address' };
  }

  // Check MX records for domain (verify domain exists) with timeout
  try {
    await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS lookup timeout')), 5000))
    ]);
  } catch (error) {
    if (error.message === 'DNS lookup timeout') {
      return { valid: false, error: 'Domain validation timeout' };
    }
    return { valid: false, error: 'Domain does not exist or has no mail servers' };
  }

  return { valid: true };
};

/**
 * Send custom email to users (for bulk email functionality)
 * @param {Object} options
 * @param {String} options.email - Recipient email
 * @param {String} options.subject - Email subject
 * @param {String} options.message - Email message content
 * @param {String} options.recipientName - Recipient name (optional)
 */
const sendCustomEmail = async ({ 
  email, 
  subject, 
  message, 
  recipientName = 'User' 
}) => {
  try {
    // Validate email before sending
    const validation = await validateEmail(email);
    if (!validation.valid) {
      console.log(`Email validation failed for ${email}: ${validation.error}`);
      throw new Error(validation.error);
    }
    console.log(`Email validation passed for ${email}`);
    const mailOptions = {
      from: `"LMS System" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: subject,
      html: `
        <!DOCTYPE html>
        <html>
        <head>
          <style>
            body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
            .container { max-width: 600px; margin: 0 auto; padding: 20px; }
            .header { background-color: #1890ff; color: white; padding: 20px; text-align: center; border-radius: 5px 5px 0 0; }
            .content { background-color: #f9f9f9; padding: 30px; border-radius: 0 0 5px 5px; }
            .message { background-color: #fff; padding: 20px; margin: 20px 0; border-left: 4px solid #1890ff; white-space: pre-wrap; }
            .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
          </style>
        </head>
        <body>
          <div class="container">
            <div class="header">
              <h1>LMS Notification</h1>
            </div>
            <div class="content">
              <p>Dear ${recipientName},</p>
              <div class="message">
                ${message.replace(/\n/g, '<br>')}
              </div>
              <p>Best regards,<br>LMS Administration Team</p>
            </div>
            <div class="footer">
              <p>This is an automated email. Please do not reply to this message.</p>
            </div>
          </div>
        </body>
        </html>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('Custom email sent:', info.messageId);
    return { success: true, messageId: info.messageId };
  } catch (error) {
    console.error('Error sending custom email:', error);
    throw error;
  }
};

module.exports = {
  sendInvitationEmail,
  sendWelcomeEmail,
  sendPasswordResetEmail,
  sendNotificationEmail,
  sendPaymentReminderEmail,
  sendTemporaryPasswordEmail,
  sendCustomEmail,
};

