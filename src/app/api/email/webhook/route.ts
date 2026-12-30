import { Webhook } from "svix";
import { recordDeliveryEvent } from "@/lib/email-delivery";
export const dynamic='force-dynamic';
/** Svix verifies the raw bytes and timestamp. Do not log recipient data/body. */
export async function POST(request:Request){
 const secret=process.env.RESEND_WEBHOOK_SECRET;if(!secret)return Response.json({error:'Webhook unavailable.'},{status:503});
 if(Number(request.headers.get('content-length')??0)>65536)return new Response(null,{status:413});
 const raw=await request.text();if(raw.length>65536)return new Response(null,{status:413});
 let event:{type:string;created_at:string;data:{email_id:string}};
 try{new Webhook(secret).verify(raw,{'svix-id':request.headers.get('svix-id')??'','svix-timestamp':request.headers.get('svix-timestamp')??'','svix-signature':request.headers.get('svix-signature')??''});event=JSON.parse(raw);if(!event||typeof event.type!=='string')throw Error('invalid_event');}catch{return Response.json({error:'Invalid webhook signature.'},{status:401});}
 return recordDeliveryEvent(event);
}
