import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import nodemailer from 'nodemailer';

@Injectable()
export class MailService {
  async sendPasswordReset(to:string, token:string){
    const host=process.env.SMTP_HOST;
    const from=process.env.SMTP_FROM;
    if(!host||!from){
      if(process.env.NODE_ENV==='production')throw new ServiceUnavailableException('Password reset mail is not configured');
      return false;
    }
    const port=Number(process.env.SMTP_PORT||587);
    const transport=nodemailer.createTransport({host,port,secure:port===465,requireTLS:process.env.SMTP_REQUIRE_TLS==='true',auth:process.env.SMTP_USER?{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD||''}:undefined});
    await transport.sendMail({from,to,subject:'Web D3 Solutions password reset',text:`A password reset was requested for your Web D3 Solutions account.\n\nReset token: ${token}\n\nOpen ${process.env.APP_ORIGIN||'your workspace'}, choose Forgot password, and enter this token with a new password. The token expires in 30 minutes. If you did not request this, ignore this message.`});
    return true;
  }
}
