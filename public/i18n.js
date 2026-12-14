/* Language support: translates the interface text in place. User content is never touched (exact-match on UI strings only). */
const LANGS = [['en', 'English'], ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['pt', 'Português'], ['it', 'Italiano'], ['ru', 'Русский'], ['tr', 'Türkçe'], ['ja', '日本語'], ['ko', '한국어'], ['zh', '中文'], ['ar', 'العربية']];
const ORDER = LANGS.slice(1).map(l => l[0]);
/* English: [es, fr, de, pt, it, ru, tr, ja, ko, zh, ar] */
const D = {
  'Home': ['Inicio', 'Accueil', 'Start', 'Início', 'Home', 'Главная', 'Ana sayfa', 'ホーム', '홈', '首页', 'الرئيسية'],
  'Jobs': ['Trabajos', 'Emplois', 'Jobs', 'Vagas', 'Lavori', 'Работа', 'İşler', '仕事', '일자리', '工作', 'الوظائف'],
  'Assets': ['Recursos', 'Ressources', 'Assets', 'Recursos', 'Risorse', 'Ресурсы', 'Varlıklar', 'アセット', '에셋', '资源', 'الأصول'],
  'Developers': ['Desarrolladores', 'Développeurs', 'Entwickler', 'Desenvolvedores', 'Sviluppatori', 'Разработчики', 'Geliştiriciler', '開発者', '개발자', '开发者', 'المطورون'],
  'Developer': ['Desarrollador', 'Développeur', 'Entwickler', 'Desenvolvedor', 'Sviluppatore', 'Разработчик', 'Geliştirici', '開発者', '개발자', '开发者', 'مطور'],
  'Messages': ['Mensajes', 'Messages', 'Nachrichten', 'Mensagens', 'Messaggi', 'Сообщения', 'Mesajlar', 'メッセージ', '메시지', '消息', 'الرسائل'],
  'Log in': ['Iniciar sesión', 'Se connecter', 'Anmelden', 'Entrar', 'Accedi', 'Войти', 'Giriş yap', 'ログイン', '로그인', '登录', 'تسجيل الدخول'],
  'Log out': ['Cerrar sesión', 'Se déconnecter', 'Abmelden', 'Sair', 'Esci', 'Выйти', 'Çıkış yap', 'ログアウト', '로그아웃', '退出', 'تسجيل الخروج'],
  'Sign up': ['Registrarse', "S'inscrire", 'Registrieren', 'Cadastrar', 'Registrati', 'Регистрация', 'Kayıt ol', '登録', '가입', '注册', 'إنشاء حساب'],
  'Create account': ['Crear cuenta', 'Créer un compte', 'Konto erstellen', 'Criar conta', 'Crea account', 'Создать аккаунт', 'Hesap oluştur', 'アカウント作成', '계정 만들기', '创建账号', 'إنشاء حساب'],
  'Create your account': ['Crea tu cuenta', 'Créez votre compte', 'Erstelle dein Konto', 'Crie sua conta', 'Crea il tuo account', 'Создайте аккаунт', 'Hesabını oluştur', 'アカウントを作成', '계정을 만드세요', '创建你的账号', 'أنشئ حسابك'],
  'Username': ['Usuario', "Nom d'utilisateur", 'Benutzername', 'Usuário', 'Nome utente', 'Имя пользователя', 'Kullanıcı adı', 'ユーザー名', '사용자 이름', '用户名', 'اسم المستخدم'],
  'Password': ['Contraseña', 'Mot de passe', 'Passwort', 'Senha', 'Password', 'Пароль', 'Şifre', 'パスワード', '비밀번호', '密码', 'كلمة المرور'],
  'Display name': ['Nombre visible', "Nom d'affichage", 'Anzeigename', 'Nome de exibição', 'Nome visualizzato', 'Отображаемое имя', 'Görünen ad', '表示名', '표시 이름', '显示名称', 'الاسم المعروض'],
  'Roblox username': ['Usuario de Roblox', "Nom d'utilisateur Roblox", 'Roblox-Benutzername', 'Usuário do Roblox', 'Nome utente Roblox', 'Ник в Roblox', 'Roblox kullanıcı adı', 'Robloxユーザー名', '로블록스 사용자 이름', 'Roblox 用户名', 'اسم مستخدم روبلوكس'],
  'Search': ['Buscar', 'Rechercher', 'Suchen', 'Buscar', 'Cerca', 'Поиск', 'Ara', '検索', '검색', '搜索', 'بحث'],
  'Send': ['Enviar', 'Envoyer', 'Senden', 'Enviar', 'Invia', 'Отправить', 'Gönder', '送信', '보내기', '发送', 'إرسال'],
  'Message': ['Mensaje', 'Message', 'Nachricht', 'Mensagem', 'Messaggio', 'Сообщение', 'Mesaj', 'メッセージ', '메시지', '消息', 'رسالة'],
  'Save profile': ['Guardar perfil', 'Enregistrer le profil', 'Profil speichern', 'Salvar perfil', 'Salva profilo', 'Сохранить профиль', 'Profili kaydet', 'プロフィールを保存', '프로필 저장', '保存资料', 'حفظ الملف'],
  'Edit profile': ['Editar perfil', 'Modifier le profil', 'Profil bearbeiten', 'Editar perfil', 'Modifica profilo', 'Изменить профиль', 'Profili düzenle', 'プロフィール編集', '프로필 편집', '编辑资料', 'تعديل الملف'],
  'Browse jobs': ['Ver trabajos', 'Voir les emplois', 'Jobs ansehen', 'Ver vagas', 'Vedi lavori', 'Смотреть работу', 'İşlere göz at', '仕事を探す', '일자리 보기', '浏览工作', 'تصفح الوظائف'],
  'Post a job': ['Publicar un trabajo', 'Publier un emploi', 'Job veröffentlichen', 'Publicar uma vaga', 'Pubblica un lavoro', 'Разместить работу', 'İş ilanı ver', '仕事を投稿', '일자리 올리기', '发布工作', 'انشر وظيفة'],
  'Publish job': ['Publicar trabajo', "Publier l'emploi", 'Job veröffentlichen', 'Publicar vaga', 'Pubblica lavoro', 'Опубликовать', 'İlanı yayınla', '投稿する', '게시하기', '发布', 'نشر الوظيفة'],
  'Sell an asset': ['Vender un recurso', 'Vendre une ressource', 'Asset verkaufen', 'Vender um recurso', 'Vendi una risorsa', 'Продать ресурс', 'Varlık sat', 'アセットを販売', '에셋 판매', '出售资源', 'بيع أصل'],
  'List asset': ['Publicar recurso', 'Lister la ressource', 'Asset einstellen', 'Listar recurso', 'Pubblica risorsa', 'Выставить ресурс', 'Varlığı listele', 'アセットを掲載', '에셋 등록', '上架资源', 'إدراج الأصل'],
  'Get asset': ['Obtener recurso', 'Obtenir', 'Asset holen', 'Obter recurso', 'Ottieni risorsa', 'Получить', 'Varlığı al', '入手', '받기', '获取', 'احصل عليه'],
  'Asset market': ['Mercado de recursos', 'Marché des ressources', 'Asset-Markt', 'Mercado de recursos', 'Mercato risorse', 'Рынок ресурсов', 'Varlık pazarı', 'アセット市場', '에셋 마켓', '资源市场', 'سوق الأصول'],
  'Hire the talent.': ['Contrata talento.', 'Recrutez les talents.', 'Heuere Talente an.', 'Contrate talentos.', 'Assumi talenti.', 'Наймите таланты.', 'Yetenekleri işe al.', '才能を雇おう。', '인재를 고용하세요.', '雇用人才。', 'وظّف المواهب.'],
  'Find the work.': ['Encuentra trabajo.', 'Trouvez du travail.', 'Finde Arbeit.', 'Encontre trabalho.', 'Trova lavoro.', 'Найдите работу.', 'İş bul.', '仕事を見つけよう。', '일을 찾으세요.', '寻找工作。', 'اعثر على عمل.'],
  'Built for Roblox developers': ['Hecho para desarrolladores de Roblox', 'Conçu pour les développeurs Roblox', 'Für Roblox-Entwickler gebaut', 'Feito para desenvolvedores Roblox', 'Creato per sviluppatori Roblox', 'Для разработчиков Roblox', 'Roblox geliştiricileri için', 'Roblox開発者のために', '로블록스 개발자를 위해', '专为 Roblox 开发者打造', 'مصمم لمطوري روبلوكس'],
  'How it works': ['Cómo funciona', 'Comment ça marche', "So funktioniert's", 'Como funciona', 'Come funziona', 'Как это работает', 'Nasıl çalışır', '使い方', '이용 방법', '如何使用', 'كيف يعمل'],
  'Three steps': ['Tres pasos', 'Trois étapes', 'Drei Schritte', 'Três passos', 'Tre passaggi', 'Три шага', 'Üç adım', '3ステップ', '세 단계', '三个步骤', 'ثلاث خطوات'],
  'Verified': ['Verificado', 'Vérifié', 'Verifiziert', 'Verificado', 'Verificato', 'Подтверждён', 'Doğrulandı', '認証済み', '인증됨', '已验证', 'موثّق'],
  'Not verified': ['No verificado', 'Non vérifié', 'Nicht verifiziert', 'Não verificado', 'Non verificato', 'Не подтверждён', 'Doğrulanmadı', '未認証', '미인증', '未验证', 'غير موثّق'],
  'Verify your Roblox account': ['Verifica tu cuenta de Roblox', 'Vérifiez votre compte Roblox', 'Roblox-Konto verifizieren', 'Verifique sua conta Roblox', 'Verifica il tuo account Roblox', 'Подтвердите аккаунт Roblox', 'Roblox hesabını doğrula', 'Robloxアカウントを認証', '로블록스 계정 인증', '验证你的 Roblox 账号', 'وثّق حساب روبلوكس'],
  'Done, check my Roblox': ['Listo, revisa mi Roblox', 'Terminé, vérifiez mon Roblox', 'Fertig, Roblox prüfen', 'Pronto, verifique meu Roblox', 'Fatto, controlla il mio Roblox', 'Готово, проверить', 'Tamam, Roblox hesabımı kontrol et', '完了、確認して', '완료, 확인해 주세요', '完成，检查我的 Roblox', 'تم، تحقق من حسابي'],
  'New phrase': ['Nueva frase', 'Nouvelle phrase', 'Neue Phrase', 'Nova frase', 'Nuova frase', 'Новая фраза', 'Yeni ifade', '新しいフレーズ', '새 문구', '新短语', 'عبارة جديدة'],
  'Get my phrase': ['Obtener mi frase', 'Obtenir ma phrase', 'Meine Phrase holen', 'Obter minha frase', 'Ottieni la frase', 'Получить фразу', 'İfademi al', 'フレーズを取得', '문구 받기', '获取短语', 'احصل على عبارتي'],
  'Skills': ['Habilidades', 'Compétences', 'Fähigkeiten', 'Habilidades', 'Competenze', 'Навыки', 'Yetenekler', 'スキル', '스킬', '技能', 'المهارات'],
  'Skill': ['Habilidad', 'Compétence', 'Fähigkeit', 'Habilidade', 'Competenza', 'Навык', 'Yetenek', 'スキル', '스킬', '技能', 'المهارة'],
  'Bio': ['Biografía', 'Bio', 'Bio', 'Bio', 'Bio', 'О себе', 'Biyografi', '自己紹介', '소개', '简介', 'نبذة'],
  'Price': ['Precio', 'Prix', 'Preis', 'Preço', 'Prezzo', 'Цена', 'Fiyat', '価格', '가격', '价格', 'السعر'],
  'Title': ['Título', 'Titre', 'Titel', 'Título', 'Titolo', 'Название', 'Başlık', 'タイトル', '제목', '标题', 'العنوان'],
  'Description': ['Descripción', 'Description', 'Beschreibung', 'Descrição', 'Descrizione', 'Описание', 'Açıklama', '説明', '설명', '描述', 'الوصف'],
  'Category': ['Categoría', 'Catégorie', 'Kategorie', 'Categoria', 'Categoria', 'Категория', 'Kategori', 'カテゴリ', '카테고리', '分类', 'الفئة'],
  'Sort': ['Ordenar', 'Trier', 'Sortieren', 'Ordenar', 'Ordina', 'Сортировка', 'Sırala', '並べ替え', '정렬', '排序', 'ترتيب'],
  'Payment': ['Pago', 'Paiement', 'Zahlung', 'Pagamento', 'Pagamento', 'Оплата', 'Ödeme', '支払い', '결제', '付款', 'الدفع'],
  'Hourly': ['Por hora', "À l'heure", 'Stündlich', 'Por hora', 'Orario', 'Почасовая', 'Saatlik', '時給', '시급', '按小时', 'بالساعة'],
  'Fixed': ['Fijo', 'Fixe', 'Festpreis', 'Fixo', 'Fisso', 'Фиксированная', 'Sabit', '固定', '고정', '固定价', 'ثابت'],
  'Revenue share': ['Reparto de ingresos', 'Partage des revenus', 'Umsatzbeteiligung', 'Divisão de receita', 'Quota di ricavi', 'Доля дохода', 'Gelir paylaşımı', 'レベニューシェア', '수익 배분', '收益分成', 'مشاركة الإيرادات'],
  'Block': ['Bloquear', 'Bloquer', 'Blockieren', 'Bloquear', 'Blocca', 'Заблокировать', 'Engelle', 'ブロック', '차단', '屏蔽', 'حظر'],
  'Delete': ['Eliminar', 'Supprimer', 'Löschen', 'Excluir', 'Elimina', 'Удалить', 'Sil', '削除', '삭제', '删除', 'حذف'],
  'Copy': ['Copiar', 'Copier', 'Kopieren', 'Copiar', 'Copia', 'Копировать', 'Kopyala', 'コピー', '복사', '复制', 'نسخ'],
  'Go home': ['Ir al inicio', "Retour à l'accueil", 'Zur Startseite', 'Ir para o início', 'Vai alla home', 'На главную', 'Ana sayfaya git', 'ホームへ', '홈으로', '返回首页', 'العودة للرئيسية'],
  'Page not found': ['Página no encontrada', 'Page introuvable', 'Seite nicht gefunden', 'Página não encontrada', 'Pagina non trovata', 'Страница не найдена', 'Sayfa bulunamadı', 'ページが見つかりません', '페이지를 찾을 수 없음', '页面未找到', 'الصفحة غير موجودة'],
  'Leave a review': ['Deja una reseña', 'Laisser un avis', 'Bewertung schreiben', 'Deixe uma avaliação', 'Lascia una recensione', 'Оставить отзыв', 'Yorum bırak', 'レビューを書く', '리뷰 남기기', '发表评价', 'اترك تقييماً'],
  'Post review': ['Publicar reseña', "Publier l'avis", 'Bewertung senden', 'Publicar avaliação', 'Pubblica recensione', 'Опубликовать отзыв', 'Yorumu gönder', 'レビュー投稿', '리뷰 등록', '提交评价', 'نشر التقييم'],
  'No reviews yet.': ['Aún no hay reseñas.', "Pas encore d'avis.", 'Noch keine Bewertungen.', 'Ainda sem avaliações.', 'Ancora nessuna recensione.', 'Отзывов пока нет.', 'Henüz yorum yok.', 'レビューはまだありません。', '아직 리뷰가 없습니다.', '暂无评价。', 'لا توجد تقييمات بعد.'],
  'No open jobs.': ['No hay trabajos abiertos.', "Pas d'emplois ouverts.", 'Keine offenen Jobs.', 'Sem vagas abertas.', 'Nessun lavoro aperto.', 'Нет открытых вакансий.', 'Açık iş yok.', '募集中の仕事はありません。', '열린 일자리가 없습니다.', '暂无开放的工作。', 'لا توجد وظائف مفتوحة.'],
  'No developers found.': ['No se encontraron desarrolladores.', 'Aucun développeur trouvé.', 'Keine Entwickler gefunden.', 'Nenhum desenvolvedor encontrado.', 'Nessuno sviluppatore trovato.', 'Разработчики не найдены.', 'Geliştirici bulunamadı.', '開発者が見つかりません。', '개발자를 찾을 수 없습니다.', '未找到开发者。', 'لم يتم العثور على مطورين.'],
  'No assets yet.': ['Aún no hay recursos.', 'Pas encore de ressources.', 'Noch keine Assets.', 'Ainda sem recursos.', 'Ancora nessuna risorsa.', 'Ресурсов пока нет.', 'Henüz varlık yok.', 'アセットはまだありません。', '아직 에셋이 없습니다.', '暂无资源。', 'لا توجد أصول بعد.'],
  'Select a conversation': ['Selecciona una conversación', 'Choisissez une conversation', 'Wähle eine Unterhaltung', 'Selecione uma conversa', 'Seleziona una conversazione', 'Выберите чат', 'Bir sohbet seç', '会話を選択', '대화를 선택하세요', '选择一个对话', 'اختر محادثة'],
  'Write a message': ['Escribe un mensaje', 'Écrivez un message', 'Nachricht schreiben', 'Escreva uma mensagem', 'Scrivi un messaggio', 'Напишите сообщение', 'Mesaj yaz', 'メッセージを書く', '메시지 쓰기', '输入消息', 'اكتب رسالة'],
  'Search jobs': ['Buscar trabajos', 'Rechercher des emplois', 'Jobs suchen', 'Buscar vagas', 'Cerca lavori', 'Поиск работы', 'İş ara', '仕事を検索', '일자리 검색', '搜索工作', 'ابحث عن وظائف'],
  'Search assets': ['Buscar recursos', 'Rechercher des ressources', 'Assets suchen', 'Buscar recursos', 'Cerca risorse', 'Поиск ресурсов', 'Varlık ara', 'アセットを検索', '에셋 검색', '搜索资源', 'ابحث عن أصول'],
  'Name or username': ['Nombre o usuario', "Nom ou nom d'utilisateur", 'Name oder Benutzername', 'Nome ou usuário', 'Nome o nome utente', 'Имя или ник', 'Ad veya kullanıcı adı', '名前またはユーザー名', '이름 또는 사용자 이름', '姓名或用户名', 'الاسم أو اسم المستخدم'],
  'Privacy': ['Privacidad', 'Confidentialité', 'Datenschutz', 'Privacidade', 'Privacy', 'Конфиденциальность', 'Gizlilik', 'プライバシー', '개인정보', '隐私', 'الخصوصية'],
  'Privacy Policy': ['Política de privacidad', 'Politique de confidentialité', 'Datenschutzerklärung', 'Política de privacidade', 'Informativa sulla privacy', 'Политика конфиденциальности', 'Gizlilik Politikası', 'プライバシーポリシー', '개인정보 처리방침', '隐私政策', 'سياسة الخصوصية'],
  'Terms': ['Términos', 'Conditions', 'Nutzungsbedingungen', 'Termos', 'Termini', 'Условия', 'Şartlar', '利用規約', '이용약관', '条款', 'الشروط'],
  'Safety': ['Seguridad', 'Sécurité', 'Sicherheit', 'Segurança', 'Sicurezza', 'Безопасность', 'Güvenlik', '安全', '안전', '安全', 'الأمان'],
  'Safety Rules': ['Reglas de seguridad', 'Règles de sécurité', 'Sicherheitsregeln', 'Regras de segurança', 'Regole di sicurezza', 'Правила безопасности', 'Güvenlik Kuralları', '安全ルール', '안전 규칙', '安全规则', 'قواعد الأمان'],
  'Free to join. No card needed.': ['Gratis. Sin tarjeta.', 'Gratuit. Pas de carte.', 'Kostenlos. Keine Karte nötig.', 'Grátis. Sem cartão.', 'Gratis. Nessuna carta.', 'Бесплатно. Без карты.', 'Ücretsiz. Kart gerekmez.', '無料。カード不要。', '무료. 카드 불필요.', '免费加入，无需银行卡。', 'مجاني. لا حاجة لبطاقة.'],
  'Skip to content': ['Saltar al contenido', 'Aller au contenu', 'Zum Inhalt', 'Pular para o conteúdo', 'Vai al contenuto', 'К содержимому', 'İçeriğe geç', '本文へ', '본문으로', '跳到内容', 'تخطى إلى المحتوى'],
  'Language': ['Idioma', 'Langue', 'Sprache', 'Idioma', 'Lingua', 'Язык', 'Dil', '言語', '언어', '语言', 'اللغة'],
  'Your controls': ['Tus controles', 'Vos contrôles', 'Deine Einstellungen', 'Seus controles', 'I tuoi controlli', 'Ваши настройки', 'Kontrolleriniz', 'あなたの設定', '내 설정', '你的控制', 'تحكماتك'],
  'Download my data': ['Descargar mis datos', 'Télécharger mes données', 'Meine Daten laden', 'Baixar meus dados', 'Scarica i miei dati', 'Скачать мои данные', 'Verilerimi indir', 'データをダウンロード', '내 데이터 다운로드', '下载我的数据', 'تنزيل بياناتي'],
  'Delete account': ['Eliminar cuenta', 'Supprimer le compte', 'Konto löschen', 'Excluir conta', 'Elimina account', 'Удалить аккаунт', 'Hesabı sil', 'アカウント削除', '계정 삭제', '删除账号', 'حذف الحساب'],
};
const PH = { 'Search jobs': 1, 'Search assets': 1, 'Name or username': 1, 'Write a message': 1, 'Message': 1 };
const KEY = 'lc-lang';
let lang = localStorage.getItem(KEY) || (navigator.language || 'en').slice(0, 2);
if (lang !== 'en' && !ORDER.includes(lang)) lang = 'en';
const orig = new WeakMap(), origA = new WeakMap();
const tr = s => { const k = s.trim(); const e = D[k]; if (!e || lang === 'en') return null; const v = e[ORDER.indexOf(lang)]; return v ? s.replace(k, v) : null; };
let busy = false;
function apply(root) {
  busy = true;
  document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => /^(SCRIPT|STYLE|TEXTAREA)$/.test(n.parentNode.nodeName) || n.parentNode.closest && n.parentNode.closest('.msg,.bubble,[data-user]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  let n; while ((n = w.nextNode())) {
    const cur = n.nodeValue; const o = orig.get(n);
    if (o !== undefined && cur === o.t) { n.nodeValue = lang === 'en' ? o.s : (tr(o.s) ?? o.s); o.t = n.nodeValue; continue; }
    const t = tr(cur); orig.set(n, { s: cur, t: t ?? cur }); if (t) n.nodeValue = t;
  }
  (root.querySelectorAll ? root : document).querySelectorAll('[placeholder],[aria-label],[title]').forEach(el => {
    for (const a of ['placeholder', 'aria-label', 'title']) {
      if (!el.hasAttribute(a)) continue; let o = origA.get(el); if (!o) origA.set(el, o = {});
      const cur = el.getAttribute(a); if (o[a] === undefined || (cur !== o[a].t)) o[a] = { s: cur, t: cur };
      const t = lang === 'en' ? o[a].s : (tr(o[a].s) ?? o[a].s); o[a].t = t; el.setAttribute(a, t);
    }
  });
  busy = false;
}
function picker() {
  const f = document.getElementById('foot'); if (!f || f.querySelector('.lang')) return;
  const s = document.createElement('select'); s.className = 'lang'; s.setAttribute('aria-label', 'Language'); s.title = 'Language';
  s.innerHTML = LANGS.map(l => `<option value="${l[0]}"${l[0] === lang ? ' selected' : ''}>${l[1]}</option>`).join('');
  s.onchange = () => { lang = s.value; localStorage.setItem(KEY, lang); apply(document.body); };
  f.append(s);
}
let q = 0;
new MutationObserver(() => { if (busy) return; cancelAnimationFrame(q); q = requestAnimationFrame(() => { picker(); apply(document.body); }); }).observe(document.body, { childList: true, subtree: true, characterData: true });
picker(); apply(document.body);
