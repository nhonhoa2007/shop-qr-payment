import type { AuthOptions } from 'next-auth';
import CredentialsProvider from 'next-auth/providers/credentials';
import { prisma } from '@server/database/prisma';
import { authorizeCredentialsLogin } from '@server/modules/admin/admin-rbac.service';
import { refreshSessionIdentity } from './session-identity.service';
import type { StaffPermission } from '@shared/constants/permissions';

const createCredentialsProvider =
  typeof CredentialsProvider === 'function'
    ? CredentialsProvider
    : (CredentialsProvider as unknown as { default: typeof CredentialsProvider })
        ?.default;

export const authOptions: AuthOptions = {
  providers: [
    createCredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials: Record<string, string> | undefined) {
        return authorizeCredentialsLogin({
          credentials,
          prismaUser: prisma.user as unknown as Parameters<
            typeof authorizeCredentialsLogin
          >[0]['prismaUser'],
        });
      },
    }),
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.isBlocked = user.isBlocked;
      }
      return refreshSessionIdentity(token,id=>prisma.user.findUnique({where:{id},
        select:{role:true,isBlocked:true,staffPermissions:{select:{permission:true}}}}));
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as string;
        session.user.isBlocked = token.isBlocked as boolean;
        session.user.permissions = (token.permissions as StaffPermission[]) || [];
      }
      return session;
    },
  },
  pages: {
    signIn: '/login',
  },
  session: { strategy: 'jwt' as const },
  secret: process.env.NEXTAUTH_SECRET,
};
