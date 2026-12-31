// Edit this file to rebrand the automation for a new client.
// Secrets and provider selection belong in environment variables (.env).
export default {
  company: {
    name: "Summit Home Services",
    shortName: "Summit",
    wordmark: "Home Services",
    trades: "HVAC & Plumbing",
    phone: "(555) 555-0100",
    email: "hello@summit-home.example",
    siteUrl: "https://summit-home.example",
    bookingUrl: "https://summit-home.example/#quote",
  },
  owner: {
    name: "Summit team",
    phone: "(555) 555-0103",
    email: "owner@summit-home.example",
  },
  timezone: "America/Chicago",
  colors: {
    primary: "#123b35",
    primaryDark: "#0b2925",
    accent: "#e9a23b",
    action: "#b94d1d",
    background: "#faf7f0",
    text: "#19302b",
    muted: "#52645e",
    soft: "#edf0e6",
  },
  // 0 = Sunday, 1 = Monday, ... 6 = Saturday. 24-hour local time.
  businessHours: {
    0: null,
    1: ["08:00", "18:00"],
    2: ["08:00", "18:00"],
    3: ["08:00", "18:00"],
    4: ["08:00", "18:00"],
    5: ["08:00", "18:00"],
    6: ["08:00", "18:00"],
  },
  ringTimeoutSeconds: 20,
  textBackCooldownMinutes: 60,
  screenCalls: false,
  averageJobValue: 450,
  estimatedConversionPercent: 100,
  currency: "USD",
  reviewReminderDays: 3,
  reviewChannel: "sms", // sms, email, or both
  reviewLinkExpiryDays: 90,
  // Google's policies restrict selectively asking only happy customers for reviews.
  // Keep a Google review option available to every customer by default.
  showGoogleLinkToEveryone: true,
  quietHours: {
    enabled: true,
    start: "20:00",
    end: "08:00",
  },
  // false = defer missed-call texts during quiet hours too.
  // true = send missed-call text-backs immediately at any hour.
  immediateTextBackDuringQuietHours: false,
  ownerNotifications: "both", // both, sms, email, none
  messages: {
    // Available placeholders: {firstName}, {name}, {service}, {company},
    // {phone}, {email}, {bookingUrl}, {reviewUrl}
    missedCall:
      "{company}: Sorry we missed you, what can we help with? Reply here or book: {bookingUrl} Reply STOP to opt out.",
    afterHours:
      "{company}: Sorry we missed you, we are closed right now. What can we help with? Reply here or book: {bookingUrl} Reply STOP to opt out.",
    review:
      "{company}: Hi {firstName}, thanks for choosing us for {service}. How did we do? {reviewUrl} Reply STOP to opt out.",
    reviewReminder:
      "{company}: Hi {firstName}, just a friendly reminder: would you share your feedback on your recent {service} job? {reviewUrl} Reply STOP to opt out.",
    reviewEmailSubject: "How did we do? — {company}",
    reminderEmailSubject: "A quick reminder — {company}",
    reviewEmail:
      "Hi {firstName},\n\nThank you for choosing {company} for {service}. We would appreciate a moment of your time to tell us how we did.\n\n{reviewUrl}\n\nThe {company} team",
    reminderEmail:
      "Hi {firstName},\n\nJust a friendly reminder from {company}. If you have a moment, we would love to hear about your recent {service} job.\n\n{reviewUrl}\n\nThe {company} team",
  },
};
