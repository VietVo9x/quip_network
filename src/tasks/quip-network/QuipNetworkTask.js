import { By, until } from 'selenium-webdriver';
import BaseTask from '../BaseTask.js';
import DataStore from '../../services/DataStore.js';
import { sleep } from '../../utils/humanBehavior.js';
import QuipPostTask from './QuipPostTask.js';

const getWebsiteUrl = (account) =>
  account?.quip_url || process.env.QUIP_REFERRAL_URL || 'https://quest.quip.network/airdrop';

/**
 * Merged flow:
 * 1. Check & login X (cột I=x, J=pass, K=2fa, L=trang thai)
 *    - chưa login → login → check suspend
 *    - đã login   → check suspend
 *    - suspend    → ghi Excel "suspend" → logout → dừng
 * 2. Unlock wallet → vào Quip → connect wallet
 * 3. Có nút "Connect X" → báo lỗi x_not_connected, dừng
 * 4. Sign Inscription trên quip.locker
 * 5. Inscribe & Share (account.quip.network/inscribe)
 * 6. Follow tất cả "Go to Account"
 * 7. Check in
 * 8. Post tweet hàng ngày (kiểm tra Quip trước khi post lên X)
 *    → claim xong đợi 5-7s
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
  static description = 'Quip Network — X login + locker + inscribe + follow + checkin + post';

  async execute(driver, account, { logger, wallet, config }) {
    const walletPassword = account.wallet_password || '';
    const walletType = (account.wallet_type || config.wallet?.type || 'metamask').toLowerCase();
    const quipUrl = getWebsiteUrl(account);

    // ── Step 1: Check & login X ──────────────────────────────────────────
    const xStatus = await this._checkAndLoginX(driver, logger, account, config);
    if (xStatus === 'suspended' || xStatus === 'login_failed') {
      return { success: false, data: { xStatus } };
    }
    // xStatus === 'ok' hoặc 'no_credentials' → tiếp tục

    // ── Step 2: Unlock wallet ─────────────────────────────────────────────
    logger.info(`Unlocking wallet (${walletType})...`);
    await wallet.unlock(walletPassword);

    // ── Step 3: Navigate to Quip → connect wallet ─────────────────────────
    logger.info(`Navigating to ${quipUrl}`);
    await driver.get(quipUrl);
    await sleep(5000);
    wallet.mainHandle = await driver.getWindowHandle();

    if (await this._hasConnectButton(driver)) {
      await this._connectWallet(driver, logger, wallet, walletPassword, walletType);
      await driver.get(quipUrl);
      await sleep(4000);
      wallet.mainHandle = await driver.getWindowHandle();
    } else {
      logger.info('Wallet already connected');
    }

    const results = { xStatus };

    // ── Step 4: Có nút "Connect X" → X chưa connect → dừng ───────────────
    const connectXBtn = await this._findOptional(driver, LOCATORS.connectXButton, 5000);
    if (connectXBtn) {
      logger.warn('[X] Chưa connect X với Quip — bỏ qua account');
      return { success: false, data: { ...results, error: 'x_not_connected' } };
    }
    logger.info('X đã kết nối với Quip — tiếp tục');

    // ── Step 5: Sign Inscription (quip.locker) ────────────────────────────
    results.lockerSigned = await this._signLocker(driver, logger, wallet, account);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // ── Step 6: Inscribe & Share ──────────────────────────────────────────
    results.inscribeShare = await this._inscribeAndShare(driver, logger, wallet, quipUrl);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // ── Step 7: Follow tất cả "Go to Account" ────────────────────────────
    results.followsDone = await this._doAllFollowQuests(driver, logger, quipUrl);
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();

    // ── Step 8: Check in ──────────────────────────────────────────────────
    results.checkedIn = await this._checkin(driver, logger);

    // ── Step 9: Post tweet hàng ngày (kiểm tra Quip trước) ───────────────
    await driver.get(quipUrl);
    await sleep(3000);
    wallet.mainHandle = await driver.getWindowHandle();
    results.post = await this._doPostTask(driver, logger, wallet, account, config, quipUrl);

    const success = !!results.checkedIn || !!results.post?.success;
    logger.info(`Result: xStatus=${xStatus}, locker=${results.lockerSigned?.signed}, follows=${results.followsDone}, checkedIn=${results.checkedIn}, post=${results.post?.success}`);
    return { success, data: results };
  }

  // ══════════════════════════════════════════════════════
  //  X LOGIN CHECK
  // ══════════════════════════════════════════════════════

  async _checkAndLoginX(driver, logger, account, config) {
    // Cột I=x (username/email), J=pass (password), K=2fa (phone/2fa)
    const xUser = account.x || '';
    const xPass = account.pass || '';
    const x2fa  = account['2fa'] || '';

    logger.info('Checking X login status...');
    await driver.get('https://x.com/home');
    await sleep(5000);

    const currentUrl = await driver.getCurrentUrl();
    logger.info(`X URL: ${currentUrl}`);

    const isLoggedIn = currentUrl.includes('/home') && await driver.executeScript(`
      return !!(document.querySelector('[data-testid="primaryColumn"]') ||
                document.querySelector('[data-testid="SideNav_NewTweet_Button"]'));
    `);

    if (!isLoggedIn) {
      if (!xUser || !xPass) {
        logger.warn('[X] Chưa đăng nhập và không có credentials trong Excel — bỏ qua X login');
        return 'no_credentials';
      }
      logger.info(`[X] Chưa đăng nhập — login (${xUser})...`);
      const loginOk = await this._loginX(driver, logger, xUser, xPass, x2fa);
      if (!loginOk) {
        logger.warn('[X] Login thất bại');
        return 'login_failed';
      }
      await sleep(5000);
    } else {
      logger.info('[X] Đã đăng nhập');
    }

    // Kiểm tra suspended
    const pageText = await driver.executeScript('return document.body ? document.body.innerText : ""');
    if (
      pageText.toLowerCase().includes('account has been suspended') ||
      (await driver.getCurrentUrl()).includes('/account/access')
    ) {
      logger.warn('[X] Tài khoản bị suspend — ghi Excel, logout');
      const dataStore = new DataStore(config);
      dataStore.updateCell(account.profileName, 'trang thai', 'suspend');
      await this._logoutFromX(driver, logger);
      return 'suspended';
    }

    logger.info('[X] Login OK — không suspend');
    return 'ok';
  }

  async _loginX(driver, logger, username, password, phone = '') {
    await driver.get('https://x.com/i/flow/login');
    await sleep(4000);

    // Nhập username
    const usernameInput = await this._findOptional(driver, By.css('input[name="text"]'), 8000);
    if (!usernameInput) { logger.warn('X login: username input không tìm thấy'); return false; }
    await usernameInput.click();
    await usernameInput.sendKeys(username);
    await sleep(500);

    // Click Next
    await driver.executeScript(`
      const btns = [...document.querySelectorAll('button')];
      const next = btns.find(b => b.textContent.trim() === 'Next');
      if (next) next.click();
    `);
    await sleep(3000);

    // Verification step (phone/username) nếu có
    const verifyInput = await this._findOptional(driver, By.css('input[data-testid="ocfEnterTextTextInput"]'), 3000);
    if (verifyInput && phone) {
      logger.info('[X] Nhập phone/username xác nhận');
      await verifyInput.click();
      await verifyInput.sendKeys(phone);
      await driver.executeScript(`
        const btns = [...document.querySelectorAll('button')];
        const next = btns.find(b => b.textContent.trim() === 'Next');
        if (next) next.click();
      `);
      await sleep(3000);
    }

    // Nhập password
    const passwordInput = await this._findOptional(driver, By.css('input[name="password"]'), 8000);
    if (!passwordInput) { logger.warn('X login: password input không tìm thấy'); return false; }
    await passwordInput.click();
    await passwordInput.sendKeys(password);
    await sleep(500);

    // Click Log in
    await driver.executeScript(`
      const btns = [...document.querySelectorAll('button')];
      const login = btns.find(b => b.textContent.trim() === 'Log in' || b.textContent.trim() === 'Sign in');
      if (login) login.click();
    `);
    await sleep(8000);

    const url = await driver.getCurrentUrl();
    const ok = url.includes('x.com/home') || url.includes('twitter.com/home');
    if (ok) logger.info('[X] Login thành công');
    else logger.warn(`[X] Login không chắc (URL: ${url})`);
    return ok;
  }

  // ══════════════════════════════════════════════════════
  //  SIGN LOCKER (QuipLocker)
  // ══════════════════════════════════════════════════════

  async _signLocker(driver, logger, wallet, account) {
    const email = account.email || '';

    const signBtn = await this._findOptional(driver, By.xpath('//a[@label="Sign Inscription"]'), 8000);
    if (!signBtn) { logger.info('"Sign Inscription" không tìm thấy — bỏ qua locker'); return { skipped: true }; }

    logger.info('Clicking "Sign Inscription"...');
    const handlesBefore = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', signBtn);
    await sleep(5000);

    const lockerTab = (await driver.getAllWindowHandles()).find(h => !handlesBefore.includes(h));
    if (!lockerTab) { logger.warn('Locker tab không mở được'); return { skipped: true }; }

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
    }

    let signed = false;
    for (let attempt = 1; attempt <= 3 && !signed; attempt++) {
      if (attempt > 1) { await driver.navigate().refresh(); await sleep(4000); }

      const signBtn2 = await this._findOptional(driver, By.xpath('//button[contains(., "Sign and Inscribe the Genesis Block")]'), 10000);
      if (!signBtn2) continue;

      await driver.executeScript('arguments[0].click();', signBtn2);
      await sleep(3000);
      await wallet.confirmTransaction(await driver.getAllWindowHandles());
      await driver.switchTo().window(lockerTab);

      const signedEl = await this._findOptional(driver,
        By.xpath('//div[contains(@class,"flex") and contains(normalize-space(.),"Signed") and .//*[local-name()="svg"]]'), 12000);
      if (signedEl) { logger.info('Locker: Signed!'); signed = true; }
    }

    await this._closeExtraTabs(driver, wallet.mainHandle);
    return { signed, email, desc };
  }

  // ══════════════════════════════════════════════════════
  //  INSCRIBE & SHARE
  // ══════════════════════════════════════════════════════

  async _inscribeAndShare(driver, logger, wallet, quipUrl) {
    const INSCRIBE_URL = 'https://account.quip.network/inscribe';
    const mainHandle = wallet.mainHandle;

    const inscribeQuestBtn = await this._findOptional(
      driver,
      By.xpath('//*[self::button or self::a][contains(., "Inscribe") and contains(., "Share")] | //*[contains(text(),"Inscribe & Share")]'),
      5000
    );
    if (!inscribeQuestBtn) { logger.info('"Inscribe & Share" không tìm thấy — bỏ qua'); return { skipped: true }; }

    logger.info('Clicking "Inscribe & Share"...');
    const handlesBefore = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', inscribeQuestBtn);
    await sleep(5000);

    const newTab = (await driver.getAllWindowHandles()).find(h => !handlesBefore.includes(h));
    if (newTab) {
      await driver.switchTo().window(newTab);
      await sleep(3000);
    } else {
      const curUrl = await driver.getCurrentUrl();
      if (!curUrl.includes('quip.network/inscribe')) { await driver.get(INSCRIBE_URL); await sleep(4000); }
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
      await driver.switchTo().window(newTab || await driver.getWindowHandle());
      await sleep(3000);
    }

    // Share button: <a href="https://x.com/intent/tweet?...">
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

    const xTab = (await driver.getAllWindowHandles()).find(h => !handlesBeforeShare.includes(h));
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

    // Submit trên Quip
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
    if (!submitClicked) { logger.warn('Submit button Inscribe & Share không tìm thấy'); return { done: false, tweetLink }; }

    await sleep(3000);
    const input = await this._findOptional(driver, By.id('contentUrl'), 8000);
    if (input) {
      await driver.executeScript('arguments[0].scrollIntoView({block:"center"});', input);
      await input.click(); await sleep(300);
      await input.clear(); await input.sendKeys(tweetLink); await sleep(2000);
    }

    const claimBtn = await this._findOptional(driver, LOCATORS.claimButton, 8000);
    if (claimBtn) { await driver.executeScript('arguments[0].click();', claimBtn); logger.info('Claim Inscribe & Share'); await sleep(5000); }

    return { done: true, tweetLink };
  }

  // ══════════════════════════════════════════════════════
  //  FOLLOW QUESTS
  // ══════════════════════════════════════════════════════

  async _doAllFollowQuests(driver, logger, quipUrl) {
    let total = 0;
    for (let i = 0; i < 10; i++) {
      const links = await driver.findElements(LOCATORS.goToAccountLink);
      if (!links.length) { logger.info('Không còn "Go to Account" link nào'); break; }

      logger.info(`Follow quest ${i + 1}: ${links.length} link(s)`);
      const prevCount = links.length;
      const done = await this._doOneFollowQuest(driver, logger);
      await driver.get(quipUrl);
      await sleep(3000);

      if (!done) {
        if ((await driver.findElements(LOCATORS.goToAccountLink)).length >= prevCount) {
          logger.warn('Follow quests: count không giảm — dừng');
          break;
        }
      } else { total++; }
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
    logger.info(`Follow quest X: ${await driver.getCurrentUrl()}`);
    await sleep(3000);

    const pageText = await driver.executeScript('return document.body.innerText || ""');
    if (pageText.toLowerCase().includes('account has been suspended')) {
      logger.warn('[X] Tài khoản bị suspend trong follow quest — logout');
      await driver.close();
      await driver.switchTo().window(mainHandle);
      await this._logoutFromX(driver, logger);
      return false;
    }

    const followBtn = await this._findOptional(driver, LOCATORS.followButton, 8000);
    if (followBtn) { await driver.executeScript('arguments[0].click();', followBtn); logger.info('Clicked Follow'); await sleep(3000); }
    else { logger.info('Follow quest: đã follow rồi'); }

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

  // ══════════════════════════════════════════════════════
  //  CHECK IN
  // ══════════════════════════════════════════════════════

  async _checkin(driver, logger) {
    logger.info('Looking for Check in button...');
    const btn = await this._findOptional(driver, By.xpath("//*[text()='Check in']"), 10000);
    if (!btn) { logger.info('Check in button not found — đã check in hoặc chưa unlock'); return false; }
    await driver.executeScript('arguments[0].click();', btn);
    const ok = await this._findOptional(driver, By.xpath("//*[text()='Check-In Succeeded!']"), 15000);
    if (ok) { logger.info('Check-In Succeeded!'); return true; }
    logger.warn('Check-In Succeeded! không xuất hiện');
    return false;
  }

  // ══════════════════════════════════════════════════════
  //  POST TASK (kiểm tra Quip trước khi post lên X)
  // ══════════════════════════════════════════════════════

  async _doPostTask(driver, logger, wallet, account, config, quipUrl) {
    // Kiểm tra Quip: task Post about Quip đã claim chưa?
    const needsPost = await driver.executeScript(`
      var btns = document.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].textContent.trim().indexOf('Submit Post') !== -1) {
          var card = btns[i].parentElement.parentElement.parentElement;
          if (card && card.innerText.indexOf('Post about Quip') !== -1) return true;
        }
      }
      return false;
    `);

    if (!needsPost) {
      logger.info('Post quest đã claim rồi — bỏ qua');
      return { skipped: true, reason: 'already claimed' };
    }

    logger.info('Post quest chưa claim — bắt đầu QuipPostTask...');
    try {
      const postResult = await new QuipPostTask().execute(driver, account, { logger, wallet, config });
      if (postResult.success) {
        const wait = 5000 + Math.floor(Math.random() * 2000); // 5-7s
        logger.info(`Post claim thành công — đợi ${Math.round(wait/1000)}s trước khi đóng`);
        await sleep(wait);
      }
      return postResult;
    } catch (e) {
      logger.error(`QuipPostTask error: ${e.message}`);
      return { success: false, error: e.message };
    }
  }

  // ══════════════════════════════════════════════════════
  //  CONNECT WALLET (main Quip)
  // ══════════════════════════════════════════════════════

  async _connectWallet(driver, logger, wallet, walletPassword, walletType = 'metamask') {
    logger.info(`Connecting wallet (${walletType})...`);
    const clicked = await driver.executeScript(`
      for (const el of document.querySelectorAll('*')) {
        const t = el.textContent.trim();
        if ((t === 'Connect Wallet' || t === 'Connect') && el.children.length === 0) { el.click(); return true; }
      }
      return false;
    `);
    if (!clicked) { logger.warn('Connect Wallet button not found'); return; }
    await sleep(3000);

    let ethBtn = await this._findOptional(driver, LOCATORS.connectWithEthereum, 5000);
    if (!ethBtn) ethBtn = await this._findOptional(driver, LOCATORS.connectWithEthereumFallback, 3000);
    if (ethBtn) { await driver.executeScript('arguments[0].click();', ethBtn); await sleep(3000); }

    await sleep(2000);
    if (!await this._clickWalletInModal(driver, walletType)) { logger.warn(`${walletType} not found in modal`); return; }
    await sleep(5000);
    await this._handleWalletPopup(driver, logger, wallet, 'connect');

    await wallet.switchToMain();
    await sleep(3000);
    const logInClicked = await driver.executeScript(`
      const btn = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Log In');
      if (btn) { btn.click(); return true; } return false;
    `);
    if (!logInClicked) logger.warn('Log In button not found');
    await sleep(5000);
    await this._handleWalletPopup(driver, logger, wallet, 'sign-1');
    await sleep(3000);
    await this._handleWalletPopup(driver, logger, wallet, 'sign-2');
  }

  // ══════════════════════════════════════════════════════
  //  LOGOUT X
  // ══════════════════════════════════════════════════════

  async _logoutFromX(driver, logger) {
    await driver.get('https://x.com/logout');
    await sleep(3000);
    const btn = await this._findOptional(driver, By.xpath('//span[text()="Log out"]'), 5000);
    if (btn) { await driver.executeScript('arguments[0].click();', btn); logger.info('[X] Đã đăng xuất'); await sleep(3000); }
    else logger.warn('[X] Không tìm thấy nút Log out');
  }

  // ══════════════════════════════════════════════════════
  //  QUIP LOCKER HELPERS
  // ══════════════════════════════════════════════════════

  async _clickDeepShadowBtn(driver, text) {
    return driver.executeScript(`${FIND_BTN_IN_SHADOW}\nconst btn = findBtn(arguments[0], document);\nif (btn) { btn.click(); return true; } return false;`, text);
  }

  async _waitForEmailInput(driver, timeout = 15000) {
    let elapsed = 0;
    while (elapsed < timeout) {
      const found = await driver.executeScript(
        `return !!document.querySelector('input[type="email"], input[placeholder*="email" i], input[name*="email" i]');`
      );
      if (found) return true;
      await sleep(500); elapsed += 500;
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
        inp.dispatchEvent(new Event('input', {bubbles:true})); inp.dispatchEvent(new Event('change', {bubbles:true}));
        return true;
      `, value);
    }
    return driver.executeScript(`
      const inputs = [...document.querySelectorAll('textarea, input[type="text"]')];
      for (const inp of inputs) {
        const ph = (inp.placeholder||'').toLowerCase(), nm = (inp.name||'').toLowerCase();
        if (ph.includes('desc')||nm.includes('desc')||ph.includes('message')||nm.includes('message')) {
          inp.focus(); inp.value = '';
          document.execCommand('insertText', false, arguments[0]);
          inp.dispatchEvent(new Event('input',{bubbles:true})); inp.dispatchEvent(new Event('change',{bubbles:true}));
          return true;
        }
      }
      const fb = document.querySelector('textarea, input[type="text"]');
      if (fb) { fb.focus(); fb.value=''; document.execCommand('insertText',false,arguments[0]); fb.dispatchEvent(new Event('input',{bubbles:true})); return true; }
      return false;
    `, value);
  }

  // ══════════════════════════════════════════════════════
  //  COMMON HELPERS
  // ══════════════════════════════════════════════════════

  async _closeExtraTabs(driver, mainHandle) {
    for (const h of await driver.getAllWindowHandles()) {
      if (h === mainHandle) continue;
      try { await driver.switchTo().window(h); await driver.close(); } catch {}
    }
    await driver.switchTo().window(mainHandle);
  }

  async _handleWalletPopup(driver, logger, wallet, label = 'popup') {
    const newHandles = (await driver.getAllWindowHandles()).filter(h => h !== wallet.mainHandle);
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
      for (const el of document.querySelectorAll('*')) {
        const t = el.textContent.trim();
        if ((t === 'Connect Wallet' || t === 'Connect') && el.children.length === 0) return true;
      }
      return false;
    `);
  }

  async _clickWalletInModal(driver, walletType = 'metamask') {
    const walletNames = { metamask: ['MetaMask', 'metamask'], okx: ['OKX', 'okx', 'OKX Wallet'] };
    const keywords = walletNames[walletType] || walletNames.metamask;
    const alt = walletType;

    let clicked = await driver.executeScript(`
      const kws = ${JSON.stringify(keywords)};
      for (const host of document.querySelectorAll('*')) {
        if (host.shadowRoot) {
          for (const btn of host.shadowRoot.querySelectorAll('button')) {
            for (const kw of kws) { if (btn.textContent.includes(kw)) { btn.click(); return true; } }
          }
        }
      }
      return false;
    `);
    if (clicked) return true;

    clicked = await driver.executeScript(`
      const kws = ${JSON.stringify(keywords)};
      for (const btn of document.querySelectorAll('button')) {
        for (const kw of kws) { if (btn.textContent.includes(kw)) { btn.click(); return true; } }
      }
      return false;
    `);
    if (clicked) return true;

    for (const iframe of await driver.findElements(By.tagName('iframe'))) {
      try {
        await driver.switchTo().frame(iframe);
        for (const kw of keywords) {
          const btns = await driver.findElements(By.xpath(`//button[contains(.,"${kw}")]`));
          if (btns.length) { await driver.executeScript('arguments[0].click();', btns[0]); await driver.switchTo().defaultContent(); return true; }
        }
        await driver.switchTo().defaultContent();
      } catch { try { await driver.switchTo().defaultContent(); } catch {} }
    }

    return driver.executeScript(`
      let imgs = document.querySelectorAll('img[alt*="${alt}" i]');
      for (const img of imgs) { const btn = img.closest('button')||img.parentElement; if (btn) { btn.click(); return true; } }
      for (const host of document.querySelectorAll('*')) {
        if (host.shadowRoot) {
          imgs = host.shadowRoot.querySelectorAll('img[alt*="${alt}" i]');
          for (const img of imgs) { const btn = img.closest('button')||img.parentElement; if (btn) { btn.click(); return true; } }
        }
      }
      return false;
    `);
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
