import { expect, test, type Page } from '@playwright/test';

const suffix=Date.now().toString(36);
const company=`Browser Demo ${suffix}`;
const email=`browser-owner-${suffix}@example.test`;
const password='Browser-only-password-123!';

async function signIn(page:Page,loginEmail=email){await page.goto('/');await page.getByLabel('Email', {exact:true}).fill(loginEmail);await page.getByLabel('Password', {exact:true}).fill(password);await page.locator('form').getByRole('button',{name:'Sign in'}).click();await expect(page.getByRole('heading',{name:/Good day/})).toBeVisible();}
async function go(page:Page,title:string){await page.getByRole('button',{name:title,exact:true}).first().click();await expect(page.getByRole('heading',{name:title,exact:true})).toBeVisible();}
async function add(page:Page,values:Record<string,string>,keepOpen=false){await page.getByRole('button',{name:/^Add /}).first().click();const form=page.locator('.fixed form').first();for(const [label,value] of Object.entries(values)){const field=form.getByLabel(new RegExp('^'+label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?: \\*)?$'));if(await field.evaluate((el)=>el.tagName)==='SELECT')await field.selectOption({label:value});else await field.fill(value);}await form.getByRole('button',{name:'Save record'}).click();await expect(page.getByRole('status')).toContainText('Record created');if(!keepOpen)await page.getByRole('button',{name:'Close'}).click();}

test.describe('Phase 1 browser workflows',()=>{
  test('desktop: onboarding, all modules, controls, documents and logout',async({page},testInfo)=>{
    test.skip(testInfo.project.name!=='desktop');
    await page.goto('/');await page.getByRole('button',{name:'Create company'}).last().click();
    await page.getByLabel('Business name').fill(company);await page.getByLabel('Registered address').fill('12 Sample Road, Pune');await page.getByLabel('Business phone').fill('9876501000');await page.getByLabel('Business email').fill(`office-${suffix}@example.test`);await page.getByLabel('Your name').fill('Browser Owner');await page.getByLabel('Your email').fill(email);await page.getByLabel('Password (12+ characters)').fill(password);await page.locator('form').getByRole('button',{name:'Create company'}).click();
    await expect(page.getByText('Company created. Sign in to continue.')).toBeVisible();await signIn(page);
    await go(page,'Branches');await add(page,{'Branch code':'PNQ','Branch name':'Pune','Address':'12 Sample Road','PIN code':'411001'});await expect(page.getByText('PNQ').first()).toBeVisible();
    await page.getByLabel('Search records').fill('PNQ');await expect(page.getByText('1 records')).toBeVisible();await page.getByLabel('Filter by status').selectOption('true');await expect(page.getByText('1 records')).toBeVisible();await page.getByRole('button',{name:'Next page'}).isDisabled();
    await go(page,'Master data');await add(page,{'Type':'vehicle type','Code':'TRUCK','Name':'Truck'});
    await go(page,'Customers');await add(page,{'Branch':'Pune','Customer code':'C001','Legal name':'Sample Manufacturer Pvt Ltd','Display name':'Sample Manufacturer','Category':'Manufacturer'});
    await go(page,'Transporters');await add(page,{'Branch':'Pune','Vendor code':'T001','Category':'Vehicle owner','Legal name':'Sample Vehicle Owner'});
    await go(page,'Vehicles');await add(page,{'Branch':'Pune','Transporter':'Sample Vehicle Owner','Registration number':'MH12AB1234','Vehicle type':'Truck','Ownership':'HIRED'},true);
    await page.getByLabel('Document type').fill('RC');await page.getByLabel('Expiry date').fill('2027-12-31');await page.getByLabel('File', { exact: true }).setInputFiles({name:'rc.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\n%%EOF')});await page.getByRole('button',{name:'Upload document'}).click();await expect(page.getByText(/rc.pdf/)).toBeVisible();
    await page.getByRole('button',{name:'Close'}).click();await go(page,'Drivers');await add(page,{'Branch':'Pune','Transporter':'Sample Vehicle Owner','Assigned vehicle':'MH12AB1234','Driver code':'D001','Name':'Sample Driver','Phone':'9876502000','Employment type':'TRANSPORTER','Licence number':'MH1234567'},true);
    await page.getByRole('button',{name:'Edit',exact:true}).click();await page.locator('.fixed form').getByLabel(/^Name(?: \*)?$/).fill('Sample Driver Updated');await page.getByRole('button',{name:'Save record'}).click();await expect(page.getByText('Record updated')).toBeVisible();
    page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'Deactivate',exact:true}).click();await expect(page.getByText('Status updated')).toBeVisible();
    await page.getByRole('button',{name:'Close'}).click();await page.getByRole('button',{name:'Settings',exact:true}).first().click();await expect(page.getByRole('heading',{name:'Company settings'})).toBeVisible();await go(page,'Access control');await expect(page.getByRole('heading',{name:'Roles'})).toBeVisible();await go(page,'Help');await expect(page.getByText(/Contact your company administrator/)).toBeVisible();
    await page.getByRole('button',{name:'Profile menu'}).click();await page.getByRole('button',{name:'Sign out'}).click();await expect(page.getByRole('heading',{name:'Welcome back'})).toBeVisible();
  });
  test('tablet and mobile: navigation and layout remain usable',async({page},testInfo)=>{
    test.skip(testInfo.project.name==='desktop');
    const responsiveEmail=`responsive-${testInfo.project.name}-${suffix}@example.test`;
    await page.request.post('http://127.0.0.1:3000/api/auth/onboard',{data:{companyName:`Responsive ${testInfo.project.name} ${suffix}`,address:'Test Street',phone:'9876503000',companyEmail:responsiveEmail,ownerName:'Responsive Owner',ownerEmail:responsiveEmail,password}});
    await signIn(page,responsiveEmail);await expect(page.getByRole('button',{name:'Branches',exact:true})).toBeVisible();await go(page,'Branches');await expect(page.getByLabel('Search records')).toBeVisible();
    const width=await page.evaluate(()=>document.documentElement.scrollWidth);expect(width).toBeLessThanOrEqual(testInfo.project.name==='mobile'?430:1100);
  });
});
