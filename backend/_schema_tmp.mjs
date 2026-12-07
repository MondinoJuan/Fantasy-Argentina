import 'reflect-metadata';
import { MikroORM } from '@mikro-orm/mysql';
const orm = await MikroORM.init({ entities: ['dist/Entities/**/*.entity.js'], clientUrl: 'mysql://x:y@127.0.0.1:1/z', connect: false, discovery: { warnWhenNoEntities: false } });
console.log(await orm.schema.getCreateSchemaSQL({ wrap: false }));
await orm.close();
