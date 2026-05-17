import { By, until } from 'selenium-webdriver';
import BaseTask from '../BaseTask.js';
import DataStore from '../../services/DataStore.js';
import { sleep } from '../../utils/humanBehavior.js';
import QuipPostTask from './QuipPostTask.js';

const getWebsiteUrl = (account) =>
  account?.quip_url || process.env.QUIP_REFERRAL_URL || 'https://quest.quip.network/airdrop';

/**
 * Merged flow (QuipNetwork + QuipLocker + QuipPost + QuipRef):
 * 1. Unlock wallet → vào Quip → connect wallet nếu chưa
 * 2. Lấy referral link → lưu Excel (QuipRef)
 * 3. Nếu có nút "Connect X" → báo lỗi x_not_connected, dừng
 * 4. Sign Inscription trên quip.locker (QuipLocker)
 * 5. Inscribe & Share: account.quip.network/inscribe → Share X → post → submit Quip
 * 6. Follow tất cả "Go to Account" (suspend → logout, follow → claim)
 * 7. Check in
 * 8. Post tweet hàng ngày (QuipPost)
 */

const LOCATORS = {
  connectWithEthereum: By.css('[data-testid="ConnectButton"]'),
  connectWithEthereumFallback: By.xpath('//button[contains(.,"Connect with Ethereum")]'),
  connectXButton: By.xpath('//button[contains(text(),"Connect X")]'),
  goToAccountLink: By.xpath('//a[contains(.,"Go to Account")]'),
  followButton: By.xpath('(//button[.//span[text()="Follow"]])[1]'),
  claimButton: By.xpath('(//span[text()="Claim"])[1]'),
};

function randomStr(len) {
  const chars = 'abcdefghijklmnopqrstuvwxyz';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

const FIND_BTN_IN_SHADOW = `
  function findBtn(text, root) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName && el.tagName.toLowerCase() === 'button' && el.innerText && el.innerText.includes(text)) return el;
      if (el.shadowRoot) { const found = findBtn(text, el.shadowRoot); if (found) return found; }
    }
    return null;
  }
`;

export default class QuipNetworkTask extends BaseTask {
  static taskName = 'quip-network';
  static description = 'Quip Network — ref link + locker + inscribe + follow + checkin + post';

  async execute(driver, account, { logger, wallet, config }) {
    const walletPassword = account.wallet_password || '';
    const walletType = (account.wallet_type || config.wallet?.type || 'metamask').toLowerCase();
    const quipUrl = getWebsiteUrl(account);

    // Step 1: Unlock wallet
    logger.info(`Unlocking wallet (${walletType})...`);
    await wallet.unlock(walletPassword);

    // Step 2: Navigate to Quip
    logger.info(`Navigating to ${quipUrl}`);
    await driver.get(quipUrl);
    await sleep(5000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 3: Connect wallet if needed
    if (await this._hasConnectButton(driver)) {
      await this._connectWallet(driver, logger, wallet, walletPassword, walletType);
      await driver.get(quipUrl);
      await sleep(4000);
      wallet.mainHandle = await driver.getWindowHandle();
    } else {
      logger.info('Wallet already connected');
    }

    const results = {};

    // Step 4: Lấy referral link → lưu Excel
    results.refLink = await this._getRefLink(driver, logger, account, config);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 5: Nếu có nút "Connect X" → X chưa connect → báo lỗi, dừng
    const connectXBtn = await this._findOptional(driver, LOCATORS.connectXButton, 5000);
    if (connectXBtn) {
      logger.warn('[X] Chưa connect X — bỏ qua account này');
      return { success: false, data: { ...results, error: 'x_not_connected' } };
    }
    logger.info('X đã kết nối — tiếp tục');

    // Step 6: Sign Inscription trên quip.locker
    results.lockerSigned = await this._signLocker(driver, logger, wallet, account);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 7: Inscribe & Share
    results.inscribeShare = await this._inscribeAndShare(driver, logger, wallet, quipUrl);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 8: Follow tất cả "Go to Account"
    results.followsDone = await this._doAllFollowQuests(driver, logger, quipUrl);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 9: Check in
    results.checkedIn = await this._checkin(driver, logger);

    // Step 10: QuipPost — post tweet hàng ngày
    logger.info('Running QuipPostTask...');
    try {
      const postResult = await new QuipPostTask().execute(driver, account, { logger, wallet, config });
      results.post = postResult.data;
      results.postSuccess = postResult.success;
    } catch (e) {
      logger.error(`QuipPostTask error: ${e.message}`);
      results.postSuccess = false;
    }

    const success = !!results.checkedIn || !!results.postSuccess;
    logger.info(`Result: ref=${!!results.refLink}, locker=${results.lockerSigned?.signed}, follows=${results.followsDone}, checkedIn=${results.checkedIn}, post=${results.postSuccess}`);
    return { success, data: results };
  }

  // ==================== Referral Link (QuipRef) ====================

  async _getRefLink(driver, logger, account, config) {
    const refBtn = await this._findOptional(driver, By.xpath("//span[text()='Get My Referral Link']"), 5000);
    if (!refBtn) {
      logger.info('"Get My Referral Link" không tìm thấy — bỏ qua');
      return null;
    }

    await driver.executeScript('arguments[0].click();', refBtn);
    await sleep(3000);

    const refLink = await driver.executeScript(`
      const input = document.querySelector('div.relative.bg-ui-secondary input[readonly]');
      return input ? input.value : null;
    `);

    if (!refLink) {
      logger.warn('Referral link input không tìm thấy trong popup');
      return null;
    }

    logger.info(`Ref link: ${refLink}`);
    const dataStore = new DataStore(config);
    dataStore.updateCell(account.profileName, 'link ref', refLink);

    // Đóng popup
    await driver.executeScript(`
      const btns = [...document.querySelectorAll('button')];
      const closeBtn = btns.find(b => b.textContent.trim() === 'Close' || b.getAttribute('aria-label') === 'Close');
      if (closeBtn) { closeBtn.click(); return; }
      document.querySelector('[data-testid="modal-close"]')?.click();
    `);
    await sleep(1000);

    return refLink;
  }

  // ==================== Sign Locker (QuipLocker) ====================

  async _signLocker(driver, logger, wallet, account) {
    const email = account.email || '';

    const signBtn = await this._findOptional(driver, By.xpath('//a[@label="Sign Inscription"]'), 8000);
    if (!signBtn) {
      logger.info('"Sign Inscription" không tìm thấy — bỏ qua locker');
      return { skipped: true };
    }

    logger.info('Clicking "Sign Inscription"...');
    const handlesBefore = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', signBtn);
    await sleep(5000);

    const allHandles = await driver.getAllWindowHandles();
    const lockerTab = allHandles.find(h => !handlesBefore.includes(h));
    if (!lockerTab) {
      logger.warn('Locker tab không mở được');
      return { skipped: true };
    }

    await driver.switchTo().window(lockerTab);
    await sleep(3000);

    // Connect wallet nếu chưa
    const connectBtn = await this._findOptional(driver, By.xpath('//button[contains(., "Connect Wallet")]'), 8000);
    if (connectBtn) {
      logger.info('Locker: Connect wallet...');
      await driver.executeScript('arguments[0].click();', connectBtn);
      await sleep(3000);

      await this._clickDeepShadowBtn(driver, 'OKX Wallet');
      await sleep(2000);
      await this._clickDeepShadowBtn(driver, 'EVM Networks');
      await sleep(2000);

      await wallet.confirmTransaction(await driver.getAllWindowHandles());
      await driver.switchTo().window(lockerTab);
      await sleep(3000);
    }

    const desc = randomStr(10 + Math.floor(Math.random() * 3));

    // Nếu "Sign and Inscribe" đã hiện → bỏ qua form
    const signBtnEarly = await this._findOptional(driver, By.xpath('//button[contains(., "Sign and Inscribe the Genesis Block")]'), 4000);
    if (!signBtnEarly) {
      logger.info(`Locker: điền email="${email}" desc="${desc}"`);
      await this._waitForEmailInput(driver, 15000);
      await this._fillInput(driver, 'email', email);
      await sleep(500);
      await this._fillInput(driver, 'desc', desc);
      await sleep(1000);

      const inscribeNoSignBtn = await this._findOptional(driver,
        By.xpath('//button[@type="submit" and contains(., "Inscribe the Genesis Block Without Signing")]'), 15000);
      if (!inscribeNoSignBtn) {
        logger.warn('Locker: "Inscribe Without Signing" không tìm thấy');
        await this._closeExtraTabs(driver, wallet.mainHandle);
        return { skipped: true, reason: 'Inscribe Without Signing not found' };
      }
      await driver.executeScript('arguments[0].click();', inscribeNoSignBtn);
      logger.info('Locker: Clicked "Inscribe Without Signing"');
    }

    // Sign and Inscribe với retry
    let signed = false;
    for (let attempt = 1; attempt <= 3 && !signed; attempt++) {
      if (attempt > 1) {
        logger.info(`Locker: F5 reload (attempt ${attempt})...`);
        await driver.navigate().refresh();
        await sleep(4000);
      }

      const signBtn2 = await this._findOptional(driver, By.xpath('//button[contains(., "Sign and Inscribe the Genesis Block")]'), 10000);
      if (!signBtn2) { logger.warn(`Locker attempt ${attempt}: "Sign and Inscribe" không tìm thấy`); continue; }

      await driver.executeScript('arguments[0].click();', signBtn2);
      logger.info(`Locker attempt ${attempt}: Clicked "Sign and Inscribe"`);
      await sleep(3000);

      await wallet.confirmTransaction(await driver.getAllWindowHandles());
      await driver.switchTo().window(lockerTab);

      const signedEl = await this._findOptional(driver,
        By.xpath('//div[contains(@class,"flex") and contains(normalize-space(.),"Signed") and .//*[local-name()="svg"]]'), 12000);
      if (signedEl) {
        logger.info('Locker: Signed!');
        signed = true;
      }
    }

    await this._closeExtraTabs(driver, wallet.mainHandle);
    return { signed, email, desc };
  }

  // ==================== Connect Wallet (main Quip) ====================

  async _connectWallet(driver, logger, wallet, walletPassword, walletType = 'metamask') {
    logger.info(`Connecting wallet (${walletType})...`);

    const clicked = await driver.executeScript(`
      const els = document.querySelectorAll('*');
      for (const el of els) {
        const t = el.textContent.trim();
        if ((t === 'Connect Wallet' || t === 'Connect') && el.children.length === 0) {
          el.click(); return true;
        }
      }
      return false;
    `);
    if (!clicked) { logger.warn('Connect Wallet button not found'); return; }
    await sleep(3000);

    logger.info('Clicking Connect with Ethereum...');
    let ethBtn = await this._findOptional(driver, LOCATORS.connectWithEthereum, 5000);
    if (!ethBtn) ethBtn = await this._findOptional(driver, LOCATORS.connectWithEthereumFallback, 3000);
    if (ethBtn) { await driver.executeScript('arguments[0].click();', ethBtn); await sleep(3000); }

    logger.info(`Selecting ${walletType} in modal...`);
    await sleep(2000);
    if (!await this._clickWalletInModal(driver, walletType)) { logger.warn(`${walletType} not found in modal`); return; }

    logger.info(`Clicked ${walletType}`);
    await sleep(5000);
    await this._handleWalletPopup(driver, logger, wallet, 'connect');

    await wallet.switchToMain();
    await sleep(3000);
    const logInClicked = await driver.executeScript(`
      const btns = document.querySelectorAll('button');
      for (const btn of btns) {
        if (btn.textContent.trim() === 'Log In') { btn.click(); return true; }
      }
      return false;
    `);
    if (!logInClicked) logger.warn('Log In button not found');
    await sleep(5000);

    await this._handleWalletPopup(driver, logger, wallet, 'sign-1');
    await sleep(3000);
    await this._handleWalletPopup(driver, logger, wallet, 'sign-2');
  }

  // ==================== Inscribe & Share ====================

  async _inscribeAndShare(driver, logger, wallet, quipUrl) {
    const INSCRIBE_URL = 'https://account.quip.network/inscribe';
    const mainHandle = wallet.mainHandle;

    const inscribeQuestBtn = await this._findOptional(
      driver,
      By.xpath('//*[self::button or self::a][contains(., "Inscribe") and contains(., "Share")] | //*[contains(text(),"Inscribe & Share")]'),
      5000
    );
    if (!inscribeQuestBtn) {
      logger.info('"Inscribe & Share" không tìm thấy — bỏ qua');
      return { skipped: true };
    }

    logger.info('Clicking "Inscribe & Share"...');
    const handlesBefore = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', inscribeQuestBtn);
    await sleep(5000);

    const allHandles = await driver.getAllWindowHandles();
    const newTab = allHandles.find(h => !handlesBefore.includes(h));
    if (newTab) {
      await driver.switchTo().window(newTab);
      await sleep(3000);
    } else {
      const curUrl = await driver.getCurrentUrl();
      if (!curUrl.includes('quip.network/inscribe')) {
        await driver.get(INSCRIBE_URL);
        await sleep(4000);
      }
    }

    // Connect wallet nếu chưa
    const connectWalletBtn = await this._findOptional(driver, By.xpath('//button[contains(., "Connect Wallet")]'), 5000);
    if (connectWalletBtn) {
      logger.info('Inscribe: Connect wallet...');
      await driver.executeScript('arguments[0].click();', connectWalletBtn);
      await sleep(3000);
      await this._clickWalletInModal(driver, 'okx');
      await sleep(3000);
      await wallet.confirmTransaction(await driver.getAllWindowHandles());
      const inscribeHandle = newTab || await driver.getWindowHandle();
      await driver.switchTo().window(inscribeHandle);
      await sleep(3000);
    }

    // Share button: <a href="https://x.com/intent/tweet?...">Share</a>
    const shareBtn = await this._findOptional(driver, By.xpath('//a[contains(@href,"x.com/intent/tweet")]'), 8000);
    if (!shareBtn) {
      logger.warn('Share button không tìm thấy trên inscribe page');
      await this._closeExtraTabs(driver, mainHandle);
      return { skipped: true, reason: 'Share button not found' };
    }

    logger.info('Clicking Share...');
    const handlesBeforeShare = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', shareBtn);
    await sleep(4000);

    const handlesAfterShare = await driver.getAllWindowHandles();
    const xTab = handlesAfterShare.find(h => !handlesBeforeShare.includes(h));
    if (xTab) { await driver.switchTo().window(xTab); await sleep(3000); }

    const xUrl = await driver.getCurrentUrl();
    if (!xUrl.includes('x.com') && !xUrl.includes('twitter.com')) {
      logger.warn(`Share không mở X (URL: ${xUrl})`);
      await this._closeExtraTabs(driver, mainHandle);
      return { skipped: true, reason: 'Share did not open X' };
    }

    // Kiểm tra X đã login chưa
    await sleep(2000);
    const hasCompose = await driver.executeScript(`
      return !!(document.querySelector('[data-testid="tweetTextarea_0"]') ||
                document.querySelector('[data-testid="tweetButton"]') ||
                document.querySelector('[data-testid="tweetButtonInline"]'));
    `);
    if (!hasCompose) {
      logger.warn('[X] X chưa đăng nhập — không thể post inscription tweet');
      await this._closeExtraTabs(driver, mainHandle);
      return { skipped: true, reason: 'X not logged in' };
    }

    // Post tweet (pre-filled sẵn)
    const posted = await driver.executeScript(`
      const btn = document.querySelector('[data-testid="tweetButtonInline"], [data-testid="tweetButton"]');
      if (btn && !btn.disabled) { btn.click(); return true; }
      return false;
    `);

    let tweetLink = null;
    if (posted) {
      logger.info('Đã post inscription tweet');
      await sleep(5000);
      tweetLink = await driver.executeScript(`
        const articles = document.querySelectorAll('article[data-testid="tweet"]');
        if (!articles.length) return null;
        const a = articles[0].querySelector('a[href*="/status/"] time')?.closest('a')
                || articles[0].querySelector('a[href*="/status/"]');
        return a ? a.href : null;
      `);
      if (tweetLink) logger.info(`Inscription tweet: ${tweetLink}`);
    }

    await this._closeExtraTabs(driver, mainHandle);
    wallet.mainHandle = mainHandle;

    if (!tweetLink) return { done: false, reason: 'tweet link not found' };

    // Submit tweet link trên Quip
    await driver.get(quipUrl);
    await sleep(4000);
    wallet.mainHandle = await driver.getWindowHandle();

    const submitClicked = await driver.executeScript(`
      const btns = document.querySelectorAll('button');
      for (const btn of btns) {
        if (!btn.textContent.includes('Submit')) continue;
        let el = btn.parentElement;
        for (let i = 0; i < 6 && el; i++, el = el.parentElement) {
          if (el.innerText && (el.innerText.includes('Inscribe') || el.innerText.includes('Share'))) {
            btn.click(); return true;
          }
        }
      }
      return false;
    `);
    if (!submitClicked) {
      logger.warn('Submit button cho Inscribe & Share không tìm thấy');
      return { done: false, tweetLink };
    }

    await sleep(3000);
    const input = await this._findOptional(driver, By.id('contentUrl'), 8000);
    if (input) {
      await driver.executeScript('arguments[0].scrollIntoView({block:"center"});', input);
      await input.click();
      await sleep(300);
      await input.clear();
      await input.sendKeys(tweetLink);
      await sleep(2000);
    }

    const claimBtn = await this._findOptional(driver, LOCATORS.claimButton, 8000);
    if (claimBtn) {
      await driver.executeScript('arguments[0].click();', claimBtn);
      logger.info('Clicked Claim cho Inscribe & Share');
      await sleep(5000);
    }

    return { done: true, tweetLink };
  }

  // ==================== Follow Quests ====================

  async _doAllFollowQuests(driver, logger, quipUrl) {
    let total = 0;

    for (let i = 0; i < 10; i++) {
      const links = await driver.findElements(LOCATORS.goToAccountLink);
      if (!links.length) { logger.info('Không còn "Go to Account" link nào'); break; }

      logger.info(`Follow quest ${i + 1}: tìm thấy ${links.length} link(s)`);
      const prevCount = links.length;
      const done = await this._doOneFollowQuest(driver, logger);

      await driver.get(quipUrl);
      await sleep(3000);

      if (!done) {
        const linksAfter = await driver.findElements(LOCATORS.goToAccountLink);
        if (linksAfter.length >= prevCount) { logger.warn('Follow quests: count không giảm — dừng'); break; }
      } else {
        total++;
      }
    }

    logger.info(`Hoàn thành ${total} follow quest(s)`);
    return total;
  }

  async _doOneFollowQuest(driver, logger) {
    const link = await this._findOptional(driver, LOCATORS.goToAccountLink, 3000);
    if (!link) return false;

    const mainHandle = await driver.getWindowHandle();
    const handlesBefore = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', link);
    await sleep(4000);

    const xTab = (await driver.getAllWindowHandles()).find(h => !handlesBefore.includes(h));
    if (!xTab) { logger.warn('Follow quest: X tab không mở được'); return false; }

    await driver.switchTo().window(xTab);
    logger.info(`Follow quest X URL: ${await driver.getCurrentUrl()}`);
    await sleep(3000);

    const pageText = await driver.executeScript('return document.body.innerText || ""');
    if (pageText.toLowerCase().includes('account has been suspended')) {
      logger.warn('[X] Tài khoản bị suspend — đang đăng xuất');
      await driver.close();
      await driver.switchTo().window(mainHandle);
      await this._logoutFromX(driver, logger);
      return false;
    }

    const followBtn = await this._findOptional(driver, LOCATORS.followButton, 8000);
    if (followBtn) {
      await driver.executeScript('arguments[0].click();', followBtn);
      logger.info('Follow quest: Clicked Follow');
      await sleep(3000);
    } else {
      logger.info('Follow quest: đã follow rồi');
    }

    await driver.close();
    await driver.switchTo().window(mainHandle);
    await sleep(2000);

    let claimBtn = null;
    for (let attempt = 0; attempt < 2 && !claimBtn; attempt++) {
      if (attempt > 0) { await driver.executeScript('window.scrollBy(0, 300)'); await sleep(1000); }
      claimBtn = await this._findOptional(driver, LOCATORS.claimButton, 5000);
    }

    if (claimBtn) {
      await driver.executeScript('arguments[0].scrollIntoView({block:"center"});', claimBtn);
      await driver.executeScript('arguments[0].click();', claimBtn);
      logger.info('Follow quest: Clicked Claim');
      await sleep(5000);
      const greatJob = await this._findOptional(driver, By.xpath('//*[contains(text(),"Great job")]'), 5000);
      if (greatJob) logger.info('Follow quest: Claim thành công!');
    } else {
      logger.info('Follow quest: Không tìm thấy Claim button');
    }

    return true;
  }

  // ==================== Check In ====================

  async _checkin(driver, logger) {
    logger.info('Looking for Check in button...');
    const checkInBtn = await this._findOptional(driver, By.xpath("//*[text()='Check in']"), 10000);
    if (!checkInBtn) {
      logger.info('Check in button not found — đã check in rồi hoặc chưa unlock');
      return false;
    }
    await driver.executeScript('arguments[0].click();', checkInBtn);
    logger.info('Clicked Check in...');

    const success = await this._findOptional(driver, By.xpath("//*[text()='Check-In Succeeded!']"), 15000);
    if (success) { logger.info('Check-In Succeeded!'); return true; }
    logger.warn('Check-In Succeeded! không xuất hiện');
    return false;
  }

  // ==================== Logout X ====================

  async _logoutFromX(driver, logger) {
    await driver.get('https://x.com/logout');
    await sleep(3000);
    const logoutBtn = await this._findOptional(driver, By.xpath('//span[text()="Log out"]'), 5000);
    if (logoutBtn) {
      await driver.executeScript('arguments[0].click();', logoutBtn);
      logger.info('[X] Đã đăng xuất');
      await sleep(3000);
    } else {
      logger.warn('[X] Không tìm thấy nút Log out');
    }
  }

  // ==================== QuipLocker Helpers ====================

  async _clickDeepShadowBtn(driver, text) {
    return driver.executeScript(`
      ${FIND_BTN_IN_SHADOW}
      const btn = findBtn(arguments[0], document);
      if (btn) { btn.click(); return true; }
      return false;
    `, text);
  }

  async _waitForEmailInput(driver, timeout = 15000) {
    const interval = 500;
    let elapsed = 0;
    while (elapsed < timeout) {
      const found = await driver.executeScript(
        `return !!document.querySelector('input[type="email"], input[placeholder*="email" i], input[name*="email" i]');`
      );
      if (found) return true;
      await sleep(interval);
      elapsed += interval;
    }
    return false;
  }

  async _fillInput(driver, type, value) {
    if (type === 'email') {
      return driver.executeScript(`
        const inp = document.querySelector('input[type="email"], input[placeholder*="email" i], input[name*="email" i]');
        if (!inp) return false;
        inp.focus(); inp.value = '';
        document.execCommand('insertText', false, arguments[0]);
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      `, value);
    }
    return driver.executeScript(`
      const inputs = [...document.querySelectorAll('textarea, input[type="text"]')];
      for (const inp of inputs) {
        const ph = (inp.placeholder || '').toLowerCase();
        const nm = (inp.name || '').toLowerCase();
        if (ph.includes('desc') || nm.includes('desc') || ph.includes('message') || nm.includes('message')) {
          inp.focus(); inp.value = '';
          document.execCommand('insertText', false, arguments[0]);
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
          return true;
        }
      }
      const fallback = document.querySelector('textarea, input[type="text"]');
      if (fallback) {
        fallback.focus(); fallback.value = '';
        document.execCommand('insertText', false, arguments[0]);
        fallback.dispatchEvent(new Event('input', { bubbles: true }));
        fallback.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }
      return false;
    `, value);
  }

  // ==================== Common Helpers ====================

  async _closeExtraTabs(driver, mainHandle) {
    const handles = await driver.getAllWindowHandles();
    for (const h of handles) {
      if (h === mainHandle) continue;
      try { await driver.switchTo().window(h); await driver.close(); } catch {}
    }
    await driver.switchTo().window(mainHandle);
  }

  async _handleWalletPopup(driver, logger, wallet, label = 'popup') {
    const allHandles = await driver.getAllWindowHandles();
    const newHandles = allHandles.filter(h => h !== wallet.mainHandle);
    if (!newHandles.length) { logger.info(`No ${label} popup`); return false; }
    logger.info(`${label} popup detected`);
    try {
      await wallet.confirmTransaction([wallet.mainHandle]);
      await wallet.switchToMain();
      logger.info(`${label} popup handled`);
      return true;
    } catch (e) {
      logger.warn(`${label} popup failed: ${e.message}`);
      await wallet.switchToMain();
      return false;
    }
  }

  async _hasConnectButton(driver) {
    return driver.executeScript(`
      const els = document.querySelectorAll('*');
      for (const el of els) {
        const t = el.textContent.trim();
        if ((t === 'Connect Wallet' || t === 'Connect') && el.children.length === 0) return true;
      }
      return false;
    `);
  }

  async _clickWalletInModal(driver, walletType = 'metamask') {
    const walletNames = { metamask: ['MetaMask', 'metamask'], okx: ['OKX', 'okx', 'OKX Wallet'] };
    const keywords = walletNames[walletType] || walletNames.metamask;
    const altKeyword = walletType;

    let clicked = await driver.executeScript(`
      const keywords = ${JSON.stringify(keywords)};
      for (const host of document.querySelectorAll('*')) {
        if (host.shadowRoot) {
          for (const btn of host.shadowRoot.querySelectorAll('button')) {
            for (const kw of keywords) { if (btn.textContent.includes(kw)) { btn.click(); return true; } }
          }
        }
      }
      return false;
    `);
    if (clicked) return true;

    clicked = await driver.executeScript(`
      const keywords = ${JSON.stringify(keywords)};
      for (const btn of document.querySelectorAll('button')) {
        for (const kw of keywords) { if (btn.textContent.includes(kw)) { btn.click(); return true; } }
      }
      return false;
    `);
    if (clicked) return true;

    for (const iframe of await driver.findElements(By.tagName('iframe'))) {
      try {
        await driver.switchTo().frame(iframe);
        for (const kw of keywords) {
          const btns = await driver.findElements(By.xpath(`//button[contains(.,"${kw}")]`));
          if (btns.length > 0) {
            await driver.executeScript('arguments[0].click();', btns[0]);
            await driver.switchTo().defaultContent();
            return true;
          }
        }
        await driver.switchTo().defaultContent();
      } catch { try { await driver.switchTo().defaultContent(); } catch {} }
    }

    clicked = await driver.executeScript(`
      let imgs = document.querySelectorAll('img[alt*="${altKeyword}" i]');
      for (const img of imgs) { const btn = img.closest('button') || img.parentElement; if (btn) { btn.click(); return true; } }
      for (const host of document.querySelectorAll('*')) {
        if (host.shadowRoot) {
          imgs = host.shadowRoot.querySelectorAll('img[alt*="${altKeyword}" i]');
          for (const img of imgs) { const btn = img.closest('button') || img.parentElement; if (btn) { btn.click(); return true; } }
        }
      }
      return false;
    `);
    return clicked;
  }

  async _waitFor(driver, locator, timeout = 10000) {
    const el = await driver.wait(until.elementLocated(locator), timeout);
    await driver.wait(until.elementIsVisible(el), timeout);
    return el;
  }

  async _findOptional(driver, locator, timeout = 3000) {
    try { return await this._waitFor(driver, locator, timeout); }
    catch { return null; }
  }
}
