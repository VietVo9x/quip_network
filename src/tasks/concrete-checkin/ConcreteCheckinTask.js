import { By } from 'selenium-webdriver';
import BaseTask from '../BaseTask.js';
import { sleep } from '../../utils/humanBehavior.js';

const START_URL = 'https://points.concrete.xyz/profile';

export default class ConcreteCheckinTask extends BaseTask {
  static taskName = 'concrete-checkin';
  static description = 'Concrete — daily check-in at points.concrete.xyz/profile';

  async execute(driver, account, { logger, wallet, config }) {
    const walletPassword = account.wallet_password || '';

    // Step 1: Unlock wallet
    logger.info('Unlocking OKX wallet...');
    await wallet.unlock(walletPassword);

    // Step 2: Navigate
    logger.info(`Navigating to ${START_URL}...`);
    await driver.get(START_URL);
    await sleep(5000);
    wallet.mainHandle = await driver.getWindowHandle();

    // Step 3: Connect wallet nếu cần
    logger.info('Looking for Connect button...');
    const connectBtn = await this._findBySpanText(driver, 'Connect', 15000);

    if (connectBtn) {
      logger.info('Found Connect button — clicking...');
      await driver.executeScript('arguments[0].click();', connectBtn);
      await sleep(3000);

      // Chờ "Sign message" div
      logger.info('Waiting for Sign message...');
      const signMsgDiv = await this._findOptional(driver,
        By.xpath('//*[normalize-space(text())="Sign message"]'), 10000);

      if (signMsgDiv) {
        logger.info('Clicking Sign message...');
        await driver.executeScript('arguments[0].click();', signMsgDiv);
        await sleep(2500);

        // Confirm OKX popup
        logger.info('Confirming OKX popup...');
        await wallet.confirmTransaction([wallet.mainHandle]);
        await driver.switchTo().window(wallet.mainHandle);
        await sleep(3000);
      } else {
        logger.warn('Sign message not found — skipping OKX confirm');
      }
    } else {
      logger.info('Connect button not found — wallet already connected');
    }

    // Step 4: Chờ Check-in button
    logger.info('Waiting for Check-in button...');
    const checkinBtn = await this._findByText(driver, 'Check-in', 15000);

    if (!checkinBtn) {
      logger.info('Check-in button not found — may have already checked in today');
      return { success: true, data: { skipped: true } };
    }

    logger.info('Clicking Check-in...');
    await driver.executeScript('arguments[0].click();', checkinBtn);
    await sleep(2000);

    // Step 5: Chờ "Back to your progress" button rồi click
    logger.info('Waiting for Back to your progress button...');
    const backBtn = await this._findByText(driver, 'Back to your progress', 5000);

    if (backBtn) {
      await driver.executeScript('arguments[0].click();', backBtn);
      logger.info('Clicked Back to your progress — done!');
      return { success: true, data: { checkedIn: true } };
    }

    logger.warn('"Back to your progress" not found after check-in');
    return { success: false, data: { checkedIn: false } };
  }

  // Tìm button có span con với text khớp
  async _findBySpanText(driver, text, timeout = 10000) {
    return this._findOptional(driver,
      By.xpath(`//button[.//span[normalize-space(text())="${text}"]]`), timeout);
  }

  // Tìm button có text trực tiếp
  async _findByText(driver, text, timeout = 10000) {
    return this._findOptional(driver,
      By.xpath(`//button[normalize-space(text())="${text}"]`), timeout);
  }

  async _findOptional(driver, locator, timeout = 3000) {
    try {
      const { until } = await import('selenium-webdriver');
      const el = await driver.wait(until.elementLocated(locator), timeout);
      await driver.wait(until.elementIsVisible(el), timeout);
      return el;
    } catch {
      return null;
    }
  }
}
