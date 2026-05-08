import { By, until } from 'selenium-webdriver';
import BaseTask from '../BaseTask.js';
import { sleep } from '../../utils/humanBehavior.js';

const START_URL = process.env.QUIP_LOCKER_URL || 'https://quest.quip.network/airdrop';

function randomStr(len) {
  const chars = 'abcdefghijklmnopqrstuvwxyz';
  let s = '';
  for (let i = 0; i < len; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

// Tìm button theo text trong toàn bộ shadow DOM (đệ quy)
const FIND_BTN_IN_SHADOW = `
  function findBtn(text, root) {
    for (const el of root.querySelectorAll('*')) {
      if (el.tagName && el.tagName.toLowerCase() === 'button' && el.innerText && el.innerText.includes(text)) {
        return el;
      }
      if (el.shadowRoot) {
        const found = findBtn(text, el.shadowRoot);
        if (found) return found;
      }
    }
    return null;
  }
`;

export default class QuipLockerTask extends BaseTask {
  static taskName = 'quip-locker';
  static description = 'Quip Locker — sign inscription on quip.locker';

  async execute(driver, account, { logger, wallet, config }) {
    const walletPassword = account.wallet_password || '';
    const walletType = (account.wallet_type || config.wallet?.type || 'metamask').toLowerCase();
    // Email từ cột H trong Excel — đổi tên field nếu header cột H khác tên 'email'
    const email = account.email || '';

    // Step 1: Unlock wallet
    logger.info(`Unlocking wallet (${walletType})...`);
    await wallet.unlock(walletPassword);

    // Step 2: Navigate to Quip airdrop page
    logger.info(`Navigating to ${START_URL}...`);
    await driver.get(START_URL);
    await sleep(5000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 3: Tìm nút Sign Inscription (chờ tối đa 10s)
    logger.info('Looking for Sign Inscription button...');
    const signBtn = await this._findOptional(driver,
      By.xpath('//a[@label="Sign Inscription"]'), 10000);

    if (!signBtn) {
      logger.warn('Sign Inscription button not found');
      return { success: false, error: 'Sign Inscription button not found' };
    }

    // Step 4: Click Sign Inscription → mở tab 2
    const handlesBefore = await driver.getAllWindowHandles();
    await driver.executeScript('arguments[0].click();', signBtn);
    await sleep(5000);

    const allHandles = await driver.getAllWindowHandles();
    const tab2 = allHandles.find(h => !handlesBefore.includes(h));
    if (tab2) {
      await driver.switchTo().window(tab2);
      logger.info('Switched to tab 2 (quip.locker/inscribe)');
      await sleep(3000);
    } else {
      logger.info('No new tab detected — continuing on current tab');
    }
    const inscribeHandle = tab2 || wallet.mainHandle;

    // Step 5: Connect Wallet nếu chưa connect
    const connectBtn = await this._findOptional(driver,
      By.xpath('//button[contains(., "Connect Wallet")]'), 8000);

    if (connectBtn) {
      logger.info('Clicking Connect Wallet...');
      await driver.executeScript('arguments[0].click();', connectBtn);
      await sleep(3000);

      // Click OKX Wallet trong modal (shadow DOM đệ quy)
      logger.info('Looking for OKX Wallet button in shadow DOM...');
      const okxClicked = await this._clickDeepShadowBtn(driver, 'OKX Wallet');
      if (okxClicked) {
        logger.info('Clicked OKX Wallet');
        await sleep(2000);
      } else {
        logger.warn('OKX Wallet button not found');
      }

      // Click EVM Networks trong modal (shadow DOM đệ quy)
      logger.info('Looking for EVM Networks button in shadow DOM...');
      const evmClicked = await this._clickDeepShadowBtn(driver, 'EVM Networks');
      if (evmClicked) {
        logger.info('Clicked EVM Networks');
        await sleep(2000);
      } else {
        logger.warn('EVM Networks button not found');
      }

      // Confirm OKX popup
      logger.info('Confirming OKX popup (connect)...');
      await wallet.confirmTransaction(await driver.getAllWindowHandles());
      await driver.switchTo().window(inscribeHandle);
      await sleep(3000);
    } else {
      logger.info('Connect Wallet not found — wallet already connected');
    }

    // Step 6 & 7: Kiểm tra trang đang ở bước nào sau khi connect ví
    const desc = randomStr(10 + Math.floor(Math.random() * 3)); // 10–12 ký tự

    // Nếu "Sign and Inscribe" đã xuất hiện → bỏ qua form email/desc
    const signBtnEarly = await this._findOptional(driver,
      By.xpath('//button[contains(., "Sign and Inscribe the Genesis Block")]'), 4000);

    if (signBtnEarly) {
      logger.info('"Sign and Inscribe" already visible — skipping email/desc form');
    } else {
      // Chờ form email/desc xuất hiện rồi nhập
      logger.info('Waiting for email input to appear...');
      const emailReady = await this._waitForEmailInput(driver, 15000);
      if (!emailReady) {
        logger.warn('Email input not appeared after 15s — trying anyway');
      }

      logger.info(`Filling email="${email}" desc="${desc}"`);
      await this._fillInput(driver, 'email', email);
      await sleep(500);
      await this._fillInput(driver, 'desc', desc);
      await sleep(1000);

      // Chờ "Inscribe the Genesis Block Without Signing" → click
      logger.info('Waiting for "Inscribe the Genesis Block Without Signing" button...');
      const inscribeNoSignBtn = await this._findOptional(driver,
        By.xpath('//button[@type="submit" and contains(., "Inscribe the Genesis Block Without Signing")]'), 15000);

      if (!inscribeNoSignBtn) {
        logger.warn('"Inscribe the Genesis Block Without Signing" not found');
        return { success: false, error: 'Inscribe Without Signing button not found' };
      }
      await driver.executeScript('arguments[0].click();', inscribeNoSignBtn);
      logger.info('Clicked "Inscribe the Genesis Block Without Signing"');
    }

    // Step 8: Sign and Inscribe + retry tối đa 2 lần F5
    let signed = false;
    for (let attempt = 1; attempt <= 3 && !signed; attempt++) {
      if (attempt > 1) {
        logger.info(`F5 reload (attempt ${attempt})...`);
        await driver.navigate().refresh();
        await sleep(4000);
      }

      // Chờ "Sign and Inscribe the Genesis Block" xuất hiện
      logger.info(`Attempt ${attempt}: waiting for "Sign and Inscribe the Genesis Block"...`);
      const signBtn2 = await this._findOptional(driver,
        By.xpath('//button[contains(., "Sign and Inscribe the Genesis Block")]'), 10000);

      if (!signBtn2) {
        logger.warn(`Attempt ${attempt}: "Sign and Inscribe" button not found`);
        continue;
      }

      await driver.executeScript('arguments[0].click();', signBtn2);
      logger.info(`Attempt ${attempt}: clicked "Sign and Inscribe the Genesis Block"`);
      await sleep(3000);

      // Confirm OKX popup
      logger.info('Confirming OKX popup...');
      await wallet.confirmTransaction(await driver.getAllWindowHandles());
      await driver.switchTo().window(inscribeHandle);

      // Chờ "Signed" div
      logger.info('Waiting for Signed confirmation...');
      const signedEl = await this._findOptional(driver,
        By.xpath('//div[contains(@class,"flex") and contains(normalize-space(.),"Signed") and .//*[local-name()="svg"]]'),
        12000);

      if (signedEl) {
        logger.info('Signed! Task completed successfully.');
        signed = true;
      } else {
        logger.warn(`Attempt ${attempt}: "Signed" not detected`);
      }
    }

    return { success: signed, data: { email, desc } };
  }

  // Click button theo text trong nested shadow DOM
  async _clickDeepShadowBtn(driver, text) {
    return driver.executeScript(`
      ${FIND_BTN_IN_SHADOW}
      const btn = findBtn(arguments[0], document);
      if (btn) { btn.click(); return true; }
      return false;
    `, text);
  }

  // Chờ email input xuất hiện trên trang (tối đa timeout ms)
  async _waitForEmailInput(driver, timeout = 15000) {
    const interval = 500;
    let elapsed = 0;
    while (elapsed < timeout) {
      const found = await driver.executeScript(`
        return !!document.querySelector('input[type="email"], input[placeholder*="email" i], input[name*="email" i]');
      `);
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
        inp.focus();
        inp.value = '';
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
