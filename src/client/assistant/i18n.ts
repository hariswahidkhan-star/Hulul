/** Assistant UI strings (English, Arabic). Answers follow the person's own language regardless. */
export type UiLang = 'en' | 'ar';

const S = {
  en: {
    ask: 'Ask AI', title: 'Hulul AI', sub: 'Answers from the data you can access', admin: 'Admin agent', user: 'Assistant',
    placeholder: 'Ask about AP, AR, cash flow, KPIs, projects…', send: 'Send', stop: 'Stop', newChat: 'New conversation', history: 'Conversations',
    notes: 'My notes', close: 'Close', call: 'Start voice call', dictate: 'Dictate', stopDictate: 'Stop dictation', attach: 'Attach a file',
    copy: 'Copy', regenerate: 'Regenerate', edit: 'Edit and resend', save: 'Save to my notes', readAloud: 'Read aloud', confirm: 'Confirm', approve: 'Approve',
    cancel: 'Cancel', searchHistory: 'Search conversations', rename: 'Rename', delete: 'Delete', export: 'Export',
    hello: 'Hello', intro: 'Ask anything about your financial data — type, dictate or start a voice call. Answers use the same figures as the dashboards and only what you have access to.',
    notConfigured: 'The AI assistant is not configured yet. The AI owner adds provider keys under Administration → AI providers.',
    listening: 'Listening…', thinking: 'Looking at your data…', speaking: 'Speaking — tap to interrupt', connecting: 'Connecting…', ended: 'Call ended',
    muted: 'Microphone muted', end: 'End call', mute: 'Mute', unmute: 'Unmute', interrupt: 'Interrupt', sources: 'Sources', proposal: 'Proposed change — nothing is changed until you confirm',
    done: 'Done', expired: 'Expired', cancelled: 'Cancelled', opened: 'Opened', filled: 'Filled for your review — check and press the page’s own button',
    noNotes: 'No saved notes yet.', noHistory: 'No conversations yet.',
  },
  ar: {
    ask: 'اسأل الذكاء الاصطناعي', title: 'حلول AI', sub: 'إجابات من البيانات المتاحة لك', admin: 'وكيل الإدارة', user: 'المساعد',
    placeholder: 'اسأل عن الذمم الدائنة والمدينة والتدفق النقدي والمؤشرات والمشاريع…', send: 'إرسال', stop: 'إيقاف', newChat: 'محادثة جديدة', history: 'المحادثات',
    notes: 'ملاحظاتي', close: 'إغلاق', call: 'بدء مكالمة صوتية', dictate: 'إملاء', stopDictate: 'إيقاف الإملاء', attach: 'إرفاق ملف',
    copy: 'نسخ', regenerate: 'إعادة التوليد', edit: 'تعديل وإعادة الإرسال', save: 'حفظ في ملاحظاتي', readAloud: 'قراءة بصوت عالٍ', confirm: 'تأكيد', approve: 'اعتماد',
    cancel: 'إلغاء', searchHistory: 'ابحث في المحادثات', rename: 'إعادة تسمية', delete: 'حذف', export: 'تصدير',
    hello: 'مرحباً', intro: 'اسأل عن بياناتك المالية كتابةً أو إملاءً أو بمكالمة صوتية. الإجابات تستخدم أرقام لوحات المعلومات نفسها وفي حدود صلاحياتك فقط.',
    notConfigured: 'لم يتم إعداد المساعد بعد. يضيف مالك الذكاء الاصطناعي مفاتيح المزودين من الإدارة ← مزودو الذكاء الاصطناعي.',
    listening: 'أستمع…', thinking: 'أراجع بياناتك…', speaking: 'أتحدث — انقر للمقاطعة', connecting: 'جارٍ الاتصال…', ended: 'انتهت المكالمة',
    muted: 'الميكروفون مكتوم', end: 'إنهاء المكالمة', mute: 'كتم', unmute: 'إلغاء الكتم', interrupt: 'مقاطعة', sources: 'المصادر', proposal: 'تغيير مقترح — لن يتغير شيء حتى تؤكد',
    done: 'تم', expired: 'منتهي', cancelled: 'ملغى', opened: 'تم الفتح', filled: 'تمت التعبئة للمراجعة — تحقق واضغط زر الصفحة نفسها',
    noNotes: 'لا توجد ملاحظات محفوظة.', noHistory: 'لا توجد محادثات بعد.',
  },
} as const;

export type Strings = { [K in keyof (typeof S)['en']]: string };
export const strings = (l: UiLang): Strings => S[l];
